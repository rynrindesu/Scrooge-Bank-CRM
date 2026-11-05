"use strict";
/**
 * runExtraction(bucket, key): all of the crm-extraction Lambda's logic for one
 * uploaded ID image. The handler only unpacks the SQS/S3 event and calls this.
 *
 * Steps (IDT-104 "What the Lambda does"):
 *  2. jobId from onboarding/{jobId}/...; skip unless the job is Open or ExtractionPending
 *  3. Open -> ExtractionPending, committed with its audit entry before extracting
 *  4. download; over 5 MB or not JPEG / PNG / single-page PDF is an extraction error
 *  5. Textract DetectDocumentText
 *  6. parse into fields + overall confidence; for an NRIC with a back uploaded, also
 *     read the address and postal code from the back (never blocks the front's result)
 *  7. one transaction: draft + status (ExtractionReady | ManualReview) + audit,
 *     including one 'extraction' entry: uploadedBy, confidenceScore, status, extractedAt
 *  8. unreadable file -> ManualReview with extraction_error; temporary error -> throw
 *     so SQS retries, and on the final attempt fall back to ManualReview instead
 *
 * Audit entries never contain extracted values (names, ID numbers, dates of birth),
 * and nothing here logs them.
 */
const { logger } = require("@crm/shared/logging");
const { getSettings } = require("./settings");
const { detectFileType, pdfPageCount } = require("./filetype");
const { parseDocument, parseNricBack, decideStatus, readIdDocument, confirmGender, EXPECTED_FIELDS } = require("./parser");

const AGENT_ID = "system:extraction";
const MAX_ATTEMPTS = 3; // must match the queue's maxReceiveCount in extraction.yaml
const MAX_BYTES = 5 * 1024 * 1024;
const KEY_PATTERN = /^onboarding\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[^/]+$/i;

// Textract errors that retrying won't fix: the file itself is the problem.
const UNREADABLE_DOCUMENT_ERRORS = new Set([
    "UnsupportedDocumentException",
    "BadDocumentException",
    "DocumentTooLargeException",
    "InvalidParameterException",
]);

/** A problem with the uploaded file. The message is safe to show the agent. */
class UnreadableFileError extends Error {}

function defaultDeps() {
    // Sub-path imports (not the @crm/shared index) so esbuild can bundle them.
    const { query, withTransaction } = require("@crm/shared/db");
    const { auditChanges, writeAudit } = require("@crm/shared/audit");
    return {
        query,
        withTransaction,
        auditChanges,
        writeAudit,
        getObjectBytes: (...args) => require("./s3").getObjectBytes(...args),
        detectDocumentText: (...args) => require("./textract").detectDocumentText(...args),
        analyzeId: (...args) => require("./textract").analyzeId(...args),
        queryGender: (...args) => require("./textract").queryGender(...args),
        jobs: require("./jobs"),
        settings: getSettings(),
    };
}

async function downloadImage(deps, bucket, key) {
    let bytes;
    try {
        bytes = await deps.getObjectBytes(bucket, key, { maxBytes: MAX_BYTES });
    } catch (err) {
        if (err.name === "FileTooLargeError") {
            throw new UnreadableFileError("File is larger than 5 MB");
        }
        if (err.name === "NoSuchKey") throw new UnreadableFileError("Uploaded file not found");
        throw err;
    }
    if (bytes.length > MAX_BYTES) throw new UnreadableFileError("File is larger than 5 MB");
    const type = detectFileType(bytes);
    if (!type) throw new UnreadableFileError("Unsupported file type (use JPEG, PNG or a single-page PDF)");
    if (type === "pdf" && pdfPageCount(bytes) !== 1) {
        throw new UnreadableFileError("PDF must have exactly one page");
    }
    return bytes;
}

async function readText(deps, bytes) {
    try {
        return await deps.detectDocumentText(bytes);
    } catch (err) {
        if (UNREADABLE_DOCUMENT_ERRORS.has(err.name)) {
            throw new UnreadableFileError("Textract could not read the document");
        }
        throw err;
    }
}

/**
 * Parses the document, with a second read when the first falls short. If that read
 * fails, the first one stands and the agent reviews the job as usual.
 * - DetectDocumentText can skip MRZ lines, so a passport below the threshold is read with AnalyzeID.
 * - A lone "M" scores low as a line, so an NRIC whose gender is below the threshold, with
 *   nothing missing, asks Textract for that field directly.
 */
async function parseWithSecondRead(deps, job, bytes, response) {
    const parsed = parseDocument(job.doc_type, response);
    const threshold = deps.settings.confidenceThreshold;
    try {
        if (job.doc_type === "Passport" && parsed.overallConfidence < threshold) {
            const idDocument = readIdDocument(await deps.analyzeId(bytes));
            return parseDocument(job.doc_type, response, { idDocument });
        }
        if (job.doc_type === "NRIC" && parsed.missing.length === 0 && parsed.fields.gender.confidence < threshold) {
            return confirmGender(parsed, await deps.queryGender(bytes), EXPECTED_FIELDS.NRIC);
        }
        return parsed;
    } catch (err) {
        logger.warn("Second read failed; keeping the first", { jobId: job.job_id, reason: err.name });
        return parsed;
    }
}

/**
 * Address fields from the back of an NRIC. The back is extra: if it is missing or
 * unreadable the identity draft still stands and the agent types the address,
 * so only temporary errors (which SQS retries) are thrown.
 * @returns {Promise<{ fields: object, backRead: boolean }>}
 */
async function readBack(deps, bucket, job) {
    if (!job.back_object_key) return { fields: {}, backRead: false };
    try {
        const bytes = await downloadImage(deps, bucket, job.back_object_key);
        const fields = parseNricBack(await readText(deps, bytes));
        return { fields, backRead: Boolean(fields.postalCode) };
    } catch (err) {
        if (!(err instanceof UnreadableFileError)) throw err;
        logger.warn("Back of NRIC not read; the agent enters the address", { jobId: job.job_id, reason: err.message });
        return { fields: {}, backRead: false };
    }
}

/** ExtractionPending -> ManualReview with the reason, plus its audit entries, in one transaction. */
async function fallBackToManualReview(deps, jobId, reason) {
    return deps.withTransaction(async (tx) => {
        if (!(await deps.jobs.markManualReview(tx, jobId, reason))) return false;
        await deps.auditChanges(tx, {
            entityId: jobId,
            agentId: AGENT_ID,
            before: { status: "ExtractionPending", extraction_error: null },
            after: { status: "ManualReview", extraction_error: reason },
        });
        return true;
    });
}

/**
 * @param {string} bucket
 * @param {string} key  already URL-decoded
 * @param {{ receiveCount?: number, deps?: object }} [options]
 *   receiveCount: the SQS ApproximateReceiveCount (1 on the first attempt)
 * @returns {Promise<{ outcome: string, jobId?: string, reason?: string }>}
 */
async function runExtraction(bucket, key, { receiveCount = 1, deps = defaultDeps() } = {}) {
    const { jobs } = deps;
    // 2. Which job is this?
    const match = KEY_PATTERN.exec(key);
    if (!match) {
        logger.warn("Ignoring object outside onboarding/{jobId}/", { bucket });
        return { outcome: "ignored", reason: "unexpected key" };
    }
    const jobId = match[1].toLowerCase();

    const job = await jobs.findJob(deps, jobId);
    if (!job) {
        logger.warn("Skipping extraction: job not found", { jobId });
        return { outcome: "skipped", jobId, reason: "job not found" };
    }
    if (job.s3_object_key !== key) {
        logger.warn("Skipping extraction: upload is not the job's document", { jobId });
        return { outcome: "skipped", jobId, reason: "key mismatch" };
    }
    if (job.status !== "Open" && job.status !== "ExtractionPending") {
        logger.warn("Skipping extraction: job is not waiting for extraction", { jobId, status: job.status });
        return { outcome: "skipped", jobId, reason: `status ${job.status}` };
    }

    // 3. Open -> ExtractionPending, committed now so the agent sees "processing".
    if (job.status === "Open") {
        const moved = await deps.withTransaction(async (tx) => {
            if (!(await jobs.markPending(tx, jobId))) return false;
            await deps.auditChanges(tx, {
                entityId: jobId,
                agentId: AGENT_ID,
                before: { status: "Open" },
                after: { status: "ExtractionPending" },
            });
            return true;
        });
        if (!moved) {
            // Another delivery of the same event got there first.
            const current = await jobs.findJob(deps, jobId);
            if (!current || current.status !== "ExtractionPending") {
                return { outcome: "skipped", jobId, reason: "status changed" };
            }
        }
    }

    logger.info("Extraction started", { jobId, docType: job.doc_type, attempt: receiveCount });
    try {
        // 4-6. Download, read, parse.
        const bytes = await downloadImage(deps, bucket, key);
        const response = await readText(deps, bytes);
        const parsed = await parseWithSecondRead(deps, job, bytes, response);
        const { overallConfidence, missing } = parsed;
        const status = decideStatus(overallConfidence, deps.settings.confidenceThreshold);
        // The address is checked on review like any field, but doesn't change the status.
        const back = await readBack(deps, bucket, job);
        const fields = { ...parsed.fields, ...back.fields };

        // 7. Draft, status and audit entries in one transaction.
        const saved = await deps.withTransaction(async (tx) => {
            const changed = await jobs.saveDraft(tx, jobId, {
                extractedFields: fields,
                overallConfidence,
                status,
            });
            if (!changed) return false;
            await deps.auditChanges(tx, {
                entityId: jobId,
                agentId: AGENT_ID,
                before: { status: "ExtractionPending", overall_confidence: null },
                after: { status, overall_confidence: overallConfidence },
            });
            // Extraction result (Feature 6): jobId, uploadedBy (the agent who
            // started the job), confidence score and extraction time.
            await deps.writeAudit(tx, {
                crudAction: "Update",
                entityId: jobId,
                attributeName: "extraction",
                afterValue: {
                    uploadedBy: job.created_by,
                    confidenceScore: overallConfidence,
                    status,
                    ...(job.back_object_key && { backRead: back.backRead }),
                    extractedAt: new Date().toISOString(),
                },
                agentId: AGENT_ID,
            });
            return true;
        });
        if (!saved) {
            logger.warn("Draft not saved: job left ExtractionPending during extraction", { jobId });
            return { outcome: "skipped", jobId, reason: "status changed" };
        }
        logger.info("Extraction finished", {
            jobId,
            status,
            overallConfidence,
            missingFieldCount: missing.length,
            ...(job.back_object_key && { backRead: back.backRead }),
        });
        return { outcome: status, jobId };
    } catch (err) {
        // 8. Unreadable file: no point retrying.
        if (err instanceof UnreadableFileError) {
            await fallBackToManualReview(deps, jobId, err.message);
            logger.warn("Extraction fell back to manual review", { jobId, reason: err.message });
            return { outcome: "ManualReview", jobId, reason: err.message };
        }
        // Temporary error: let SQS retry, unless this was the last attempt.
        if (receiveCount >= MAX_ATTEMPTS) {
            const reason = `Extraction failed after ${MAX_ATTEMPTS} attempts (${err.name || "Error"})`;
            await fallBackToManualReview(deps, jobId, reason);
            logger.error("Extraction failed on the final attempt; fell back to manual review", {
                jobId,
                errorName: err.name,
            });
            return { outcome: "ManualReview", jobId, reason };
        }
        logger.warn("Extraction failed; SQS will retry", { jobId, attempt: receiveCount, errorName: err.name });
        throw err;
    }
}

module.exports = { runExtraction, defaultDeps, UnreadableFileError, MAX_ATTEMPTS, MAX_BYTES, AGENT_ID };
