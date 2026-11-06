"use strict";
/**
 * runExtraction() with an in-memory job store instead of Postgres. The store
 * applies the same status conditions as src/jobs.js and rolls back on errors like
 * a transaction; audit rows are written by @crm/shared's real auditChanges().
 * The real-database versions of these checks are in tests/integration/.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { auditChanges, writeAudit } = require("@crm/shared");
const { runExtraction } = require("../../src/extraction");
const { detectDocumentText, analyzeId, queryNric } = require("../../src/textract");
const { responseOf, savedTestId } = require("./helpers");

const IMAGES = path.join(__dirname, "..", "..", "fixtures", "images");
const JOB_ID = "0a7c2f10-5d3e-4b8a-9c61-2e4f7a9b1c3d";
const AGENT = "11111111-1111-4111-8111-111111111111";
const NRIC_PERSONAL_DATA = ["TAN", "KOW", "S1234567D", "1990-01-01", "01-01-1990"];

// back: the back-of-NRIC image name, or "missing" for a back that was never uploaded.
function world({ status = "Open", docType = "NRIC", image = "nric-specimen-front.png", bytes, textract, threshold = 90, back } = {}) {
    const key = `onboarding/${JOB_ID}/front.png`;
    const backKey = back ? `onboarding/${JOB_ID}/document-back` : null;
    const db = {
        job: {
            job_id: JOB_ID,
            doc_type: docType,
            s3_object_key: key,
            back_object_key: backKey,
            status,
            created_by: AGENT,
            extracted_fields: null,
            overall_confidence: null,
            extraction_error: null,
        },
        audit: [],
    };
    const update = (from, changes) => {
        if (!db.job || db.job.status !== from) return false;
        Object.assign(db.job, changes);
        return true;
    };
    const jobs = {
        findJob: async () => (db.job ? { ...db.job } : null),
        markPending: async () => update("Open", { status: "ExtractionPending" }),
        saveDraft: async (tx, id, { extractedFields, overallConfidence, status: s }) =>
            update("ExtractionPending", {
                extracted_fields: extractedFields,
                overall_confidence: overallConfidence,
                status: s,
                extraction_error: null,
            }),
        markManualReview: async (tx, id, reason) =>
            update("ExtractionPending", { status: "ManualReview", extraction_error: reason }),
    };
    const tx = {
        query: async (sql, params) => {
            assert.match(sql, /INSERT INTO .*audit_log/);
            const [crud_action, entity_id, attribute_name, before_value, after_value, agent_id] = params;
            db.audit.push({ crud_action, entity_id, attribute_name, before_value, after_value, agent_id });
            return { rows: [{ log_id: String(db.audit.length) }], rowCount: 1 };
        },
    };
    const deps = {
        jobs,
        query: async () => assert.fail("runExtraction should query through deps.jobs"),
        withTransaction: async (fn) => {
            const snapshot = structuredClone({ job: db.job, audit: db.audit });
            try {
                return await fn(tx);
            } catch (err) {
                db.job = snapshot.job;
                db.audit = snapshot.audit;
                throw err;
            }
        },
        auditChanges,
        writeAudit,
        getObjectBytes: async (bucket, objectKey) => {
            if (objectKey !== backKey) return bytes ?? fs.readFileSync(path.join(IMAGES, image));
            if (back === "missing") throw Object.assign(new Error("not found"), { name: "NoSuchKey" });
            return fs.readFileSync(path.join(IMAGES, back));
        },
        detectDocumentText: textract ?? ((b) => detectDocumentText(b, { mode: "fixture" })),
        analyzeId: (b) => analyzeId(b, { mode: "fixture" }),
        queryNric: (b) => queryNric(b, { mode: "fixture" }),
        settings: { confidenceThreshold: threshold },
    };
    return { db, deps, key };
}

const run = (w, receiveCount) =>
    runExtraction("crm-client-documents-local", w.key, { deps: w.deps, receiveCount });
// The 'extraction' entry carries a timestamp, so it's checked on its own (extractionEntry).
const auditSummary = (db) =>
    db.audit
        .filter((a) => a.attribute_name !== "extraction")
        .map((a) => `${a.attribute_name}: ${a.before_value} -> ${a.after_value}`);
const extractionEntries = (db) =>
    db.audit.filter((a) => a.attribute_name === "extraction").map((a) => JSON.parse(a.after_value));
const awsError = (name) => Object.assign(new Error(`${name} (simulated)`), { name });

// ---------- Happy paths ----------

test("NRIC: Open -> ExtractionPending -> ExtractionReady, with the draft and audit entries", async () => {
    const w = world();
    const result = await run(w);

    assert.deepEqual(result, { outcome: "ExtractionReady", jobId: JOB_ID });
    assert.equal(w.db.job.status, "ExtractionReady");
    assert.equal(w.db.job.overall_confidence, 98);
    assert.equal(w.db.job.extracted_fields.idNumber.value, "S1234567D");
    assert.equal(w.db.job.extraction_error, null);
    assert.deepEqual(auditSummary(w.db), [
        "status: Open -> ExtractionPending",
        "status: ExtractionPending -> ExtractionReady",
        "overall_confidence: null -> 98",
    ]);
    const [entry, ...more] = extractionEntries(w.db);
    assert.equal(more.length, 0);
    const { extractedAt, ...rest } = entry;
    assert.deepEqual(rest, { uploadedBy: AGENT, confidenceScore: 98, status: "ExtractionReady" });
    assert.ok(!Number.isNaN(Date.parse(extractedAt)) && extractedAt.endsWith("Z"));
    for (const a of w.db.audit) {
        assert.equal(a.crud_action, "Update");
        assert.equal(a.entity_id, JOB_ID);
        assert.equal(a.agent_id, "system:extraction");
    }
});

const LOW_PASSPORT = responseOf([
    ["P<SWEERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", 82.55],
    ["L898902C36SWE7408122F1204159ZE184226B<<<<<10", 91],
]);

test("Passport: below the threshold ends in ManualReview with the draft kept", async () => {
    const w = world({ docType: "Passport", textract: async () => LOW_PASSPORT });
    w.deps.analyzeId = async () => ({});
    const result = await run(w);

    assert.equal(result.outcome, "ManualReview");
    assert.equal(w.db.job.overall_confidence, 82.55);
    assert.equal(w.db.job.extracted_fields.passportNumber.value, "L898902C3");
    assert.equal(w.db.job.extraction_error, null);
    assert.deepEqual(
        extractionEntries(w.db).map(({ extractedAt, ...rest }) => rest),
        [{ uploadedBy: AGENT, confidenceScore: 82.55, status: "ManualReview" }],
    );
});

const LOW_GENDER_NRIC = () => savedTestId("ic/ic-01.png");

test("NRIC: a low gender line confirmed by the query reaches ExtractionReady", async () => {
    const { detect, nricQuery } = LOW_GENDER_NRIC();
    const w = world({ textract: async () => detect });
    w.deps.queryNric = async () => nricQuery;

    assert.equal((await run(w)).outcome, "ExtractionReady");
    assert.equal(w.db.job.extracted_fields.gender.value, "Male");
    assert.ok(w.db.job.overall_confidence >= 90);
});

test("NRIC: if the query fails, the first read stands in ManualReview", async () => {
    const { detect } = LOW_GENDER_NRIC();
    const w = world({ textract: async () => detect });
    w.deps.queryNric = async () => { throw awsError("AccessDeniedException"); };

    assert.equal((await run(w)).outcome, "ManualReview");
    assert.equal(w.db.job.overall_confidence, 89.84);
    assert.equal(w.db.job.extraction_error, null);
});

test("NRIC: no query when the gender and name are already above the threshold or a field is missing", async () => {
    let calls = 0;
    const count = async () => { calls += 1; return {}; };
    const ready = world({ textract: async () => savedTestId("ic/ic-02.png").detect });
    ready.deps.queryNric = count;
    await run(ready);
    const missing = world({ textract: async () => savedTestId("fail/ic/ic-wrong-check-letter.png").detect });
    missing.deps.queryNric = count;
    await run(missing);
    assert.equal(calls, 0);
});

test("Passport: above the threshold needs no second read", async () => {
    let calls = 0;
    const w = world({ docType: "Passport", image: "passport-specimen.png" });
    w.deps.analyzeId = async () => { calls += 1; return {}; };

    assert.equal((await run(w)).outcome, "ExtractionReady");
    assert.equal(calls, 0);
});

test("Passport: a skipped MRZ is read by AnalyzeID and reaches ExtractionReady", async () => {
    const { detect, analyzeId } = savedTestId("passport/passport-16.png");
    const w = world({ docType: "Passport", textract: async () => detect });
    w.deps.analyzeId = async () => analyzeId;

    assert.equal((await run(w)).outcome, "ExtractionReady");
    assert.equal(w.db.job.extracted_fields.passportNumber.value, "A7339031L");
    assert.ok(w.db.job.overall_confidence >= 90);
});

test("Passport: if the second read fails, the first read stands in ManualReview", async () => {
    const w = world({ docType: "Passport", textract: async () => LOW_PASSPORT });
    w.deps.analyzeId = async () => { throw awsError("AccessDeniedException"); };

    assert.equal((await run(w)).outcome, "ManualReview");
    assert.equal(w.db.job.overall_confidence, 82.55);
    assert.equal(w.db.job.extraction_error, null);
});

test("a throttled second read is thrown for SQS to retry", async () => {
    const passport = world({ docType: "Passport", textract: async () => LOW_PASSPORT });
    passport.deps.analyzeId = async () => { throw awsError("ThrottlingException"); };
    await assert.rejects(run(passport, 1), { name: "ThrottlingException" });
    assert.equal(passport.db.job.status, "ExtractionPending");
    assert.equal(passport.db.job.extracted_fields, null);

    const nric = world({ textract: async () => LOW_GENDER_NRIC().detect });
    nric.deps.queryNric = async () => { throw awsError("ProvisionedThroughputExceededException"); };
    await assert.rejects(run(nric, 2), { name: "ProvisionedThroughputExceededException" });
    assert.equal(nric.db.job.status, "ExtractionPending");
});

test("a throttled second read on the final attempt keeps the first read's draft in ManualReview", async () => {
    const w = world({ docType: "Passport", textract: async () => LOW_PASSPORT });
    w.deps.analyzeId = async () => { throw awsError("ThrottlingException"); };

    assert.equal((await run(w, 3)).outcome, "ManualReview");
    assert.equal(w.db.job.overall_confidence, 82.55);
    assert.equal(w.db.job.extracted_fields.passportNumber.value, "L898902C3");
    assert.equal(w.db.job.extraction_error, null);
});

test("a second read the parser can't handle keeps the first read and is logged as an error", async (t) => {
    const lines = [];
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, "write", (chunk, ...rest) => {
        lines.push(String(chunk));
        return write(chunk, ...rest);
    });
    const w = world({ docType: "Passport", textract: async () => LOW_PASSPORT });
    w.deps.analyzeId = async () => ({ IdentityDocuments: [{ IdentityDocumentFields: [null] }] });

    const result = await run(w, 1);
    t.mock.restoreAll();

    assert.equal(result.outcome, "ManualReview");
    assert.equal(w.db.job.overall_confidence, 82.55);
    assert.equal(w.db.job.extracted_fields.passportNumber.value, "L898902C3");
    const errors = lines.flatMap((l) => l.split("\n")).filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.level === "error");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].message, "Second read could not be parsed; keeping the first");
    assert.equal(errors[0].errorName, "TypeError");
    assert.match(errors[0].errorMessage, /Cannot read properties of null/);
    assert.ok(errors[0].stack);
});

test("the threshold comes from settings (EXTRACTION_CONFIDENCE_THRESHOLD)", async () => {
    const w = world({ docType: "Passport", image: "passport-specimen.png", threshold: 80 });
    assert.equal((await run(w)).outcome, "ExtractionReady");
});

test("an ExtractionPending job (an SQS retry) continues without a second pending audit entry", async () => {
    const w = world({ status: "ExtractionPending" });
    assert.equal((await run(w)).outcome, "ExtractionReady");
    assert.deepEqual(auditSummary(w.db), [
        "status: ExtractionPending -> ExtractionReady",
        "overall_confidence: null -> 98",
    ]);
});

// ---------- Skips ----------

test("a Discarded job is skipped and left unchanged", async () => {
    const w = world({ status: "Discarded" });
    const before = structuredClone(w.db.job);

    const result = await run(w);

    assert.equal(result.outcome, "skipped");
    assert.deepEqual(w.db.job, before);
    assert.equal(w.db.audit.length, 0);
});

test("the same event twice: second run is skipped, no errors, no duplicate audit entries", async () => {
    const w = world();
    await run(w);
    const auditAfterFirst = w.db.audit.length;

    const second = await run(w);

    assert.equal(second.outcome, "skipped");
    assert.equal(w.db.audit.length, auditAfterFirst);
});

test("a missing job is skipped", async () => {
    const w = world();
    w.db.job = null;
    assert.equal((await run(w)).outcome, "skipped");
});

test("an object outside onboarding/{jobId}/ is ignored", async () => {
    const w = world();
    const result = await runExtraction("b", "manual/abc/front.png", { deps: w.deps });
    assert.equal(result.outcome, "ignored");
    assert.equal(w.db.job.status, "Open");
});

test("an upload that isn't the job's own document is skipped", async () => {
    const w = world();
    const result = await runExtraction("b", `onboarding/${JOB_ID}/other.png`, { deps: w.deps });
    assert.equal(result.reason, "key mismatch");
    assert.equal(w.db.job.status, "Open");
});

test("a job discarded while Textract was running keeps Discarded and gets no draft", async () => {
    const w = world();
    w.deps.detectDocumentText = async (b) => {
        w.db.job.status = "Discarded"; // the agent discards mid-extraction
        return detectDocumentText(b, { mode: "fixture" });
    };

    const result = await run(w);

    assert.equal(result.outcome, "skipped");
    assert.equal(w.db.job.status, "Discarded");
    assert.equal(w.db.job.extracted_fields, null);
});

// ---------- Errors ----------

test("an unsupported file type ends in ManualReview with extraction_error set", async () => {
    const w = world({ bytes: Buffer.from("just some text, not an image") });
    const result = await run(w);

    assert.equal(result.outcome, "ManualReview");
    assert.equal(w.db.job.status, "ManualReview");
    assert.match(w.db.job.extraction_error, /Unsupported file type/);
    assert.deepEqual(auditSummary(w.db).slice(1), [
        "status: ExtractionPending -> ManualReview",
        `extraction_error: null -> ${w.db.job.extraction_error}`,
    ]);
});

test("a file over 5 MB is an extraction error", async () => {
    const big = Buffer.alloc(5 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff]);
    const w = world({ bytes: big });
    await run(w);
    assert.equal(w.db.job.extraction_error, "File is larger than 5 MB");
});

test("a multi-page PDF is an extraction error", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >>\n2 0 obj << /Type /Page >>\n/Type /Pages");
    const w = world({ bytes: pdf });
    await run(w);
    assert.equal(w.db.job.extraction_error, "PDF must have exactly one page");
});

test("a document Textract can't read ends in ManualReview without retrying", async () => {
    const w = world({ textract: async () => { throw awsError("BadDocumentException"); } });
    const result = await run(w, 1);
    assert.equal(result.outcome, "ManualReview");
    assert.equal(w.db.job.extraction_error, "Textract could not read the document");
});

test("a temporary error is thrown for SQS to retry, then falls back on the third attempt", async () => {
    const w = world({ textract: async () => { throw awsError("ThrottlingException"); } });

    await assert.rejects(run(w, 1), { name: "ThrottlingException" });
    assert.equal(w.db.job.status, "ExtractionPending");
    await assert.rejects(run(w, 2), { name: "ThrottlingException" });
    assert.equal(w.db.job.status, "ExtractionPending");

    const third = await run(w, 3);

    assert.equal(third.outcome, "ManualReview");
    assert.equal(w.db.job.status, "ManualReview");
    assert.equal(w.db.job.extraction_error, "Extraction failed after 3 attempts (ThrottlingException)");
});

// ---------- Transactions, audit and logging ----------

test("draft, status and audit entries commit together: a failed audit write rolls back the draft", async () => {
    const w = world();
    let calls = 0;
    w.deps.auditChanges = async (tx, entry) => {
        calls += 1;
        if (calls === 2) throw new Error("audit insert failed");
        return auditChanges(tx, entry);
    };

    await assert.rejects(run(w, 1), /audit insert failed/);

    assert.equal(w.db.job.status, "ExtractionPending");
    assert.equal(w.db.job.extracted_fields, null);
    assert.equal(w.db.job.overall_confidence, null);
    assert.deepEqual(auditSummary(w.db), ["status: Open -> ExtractionPending"]);
    assert.deepEqual(extractionEntries(w.db), []);
});

test("a failed 'extraction' audit entry rolls back the draft too", async () => {
    const w = world();
    w.deps.writeAudit = async () => {
        throw new Error("audit insert failed");
    };

    await assert.rejects(run(w, 1), /audit insert failed/);

    assert.equal(w.db.job.status, "ExtractionPending");
    assert.equal(w.db.job.extracted_fields, null);
    assert.deepEqual(auditSummary(w.db), ["status: Open -> ExtractionPending"]);
});

test("audit entries never contain the extracted personal data", async () => {
    const w = world();
    await run(w);
    const audited = JSON.stringify(w.db.audit);
    for (const value of NRIC_PERSONAL_DATA) assert.ok(!audited.includes(value), `audit contains ${value}`);
});

test("logs contain the jobId but no ID numbers, names or dates of birth", async (t) => {
    const lines = [];
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, "write", (chunk, ...rest) => {
        lines.push(String(chunk));
        return write(chunk, ...rest);
    });

    await run(world());
    t.mock.restoreAll();

    const logged = lines.join("");
    assert.match(logged, new RegExp(JOB_ID));
    for (const value of NRIC_PERSONAL_DATA) assert.ok(!logged.includes(value), `logs contain ${value}`);
});

// ---------- Back of the NRIC (address) ----------

const extractionEntry = (db) => JSON.parse(db.audit.find((a) => a.attribute_name === "extraction").after_value);

test("NRIC with its back: the address and postal code join the draft; the status still follows the front", async () => {
    const w = world({ back: "nric-specimen-back.png" });
    const result = await run(w);
    assert.equal(result.outcome, "ExtractionReady");
    assert.equal(w.db.job.extracted_fields.address.value, "BLK 123 EXAMPLE AVENUE 4, #05-67");
    assert.equal(w.db.job.extracted_fields.postalCode.value, "123456");
    assert.equal(w.db.job.extracted_fields.fullName.value, "TAN AH KOW");
    // The front's confidence (98, after the NRIC query) decides the status; the address doesn't lower or raise it.
    assert.equal(w.db.job.overall_confidence, 98);
    assert.equal(extractionEntry(w.db).backRead, true);
    assert.doesNotMatch(JSON.stringify(w.db.audit), /EXAMPLE AVENUE|123456/);
});

test("an unreadable back leaves the address for the agent; the identity draft is still saved", async () => {
    for (const back of ["missing", "nric-specimen-back-glare.png"]) {
        const w = world({ back });
        const result = await run(w);
        assert.equal(result.outcome, "ExtractionReady", back);
        assert.equal(w.db.job.extracted_fields.address, undefined, back);
        assert.equal(w.db.job.extracted_fields.fullName.value, "TAN AH KOW", back);
        assert.equal(extractionEntry(w.db).backRead, false, back);
    }
});

test("a job without a back reads only the front and records nothing about a back", async () => {
    const w = world();
    await run(w);
    assert.equal(w.db.job.extracted_fields.address, undefined);
    assert.equal("backRead" in extractionEntry(w.db), false);
});
