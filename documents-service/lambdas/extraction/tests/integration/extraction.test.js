"use strict";
/**
 * runExtraction() against real Postgres (team setup SQL + our migration) and an
 * S3 stand-in, both from test-env/. Run with: npm run test:integration
 * Textract runs in fixture mode, so no AWS credentials or cost.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { query, closePool, auditChanges } = require("@crm/shared");
const { runExtraction, defaultDeps } = require("../../src/extraction");
const { getClient } = require("../../src/s3");

const BUCKET = process.env.DOCUMENTS_BUCKET;
const IMAGES = path.join(__dirname, "..", "..", "fixtures", "images");
const AGENT = "5f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";

async function upload(key, bytes) {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    await getClient().send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: bytes }));
}

/** Inserts an Open job by hand (no API yet) and uploads its document. */
async function newJob({ docType = "NRIC", image = "nric-specimen-front.png", bytes, status = "Open" } = {}) {
    const jobId = randomUUID();
    const key = `onboarding/${jobId}/front.jpg`;
    await upload(key, bytes ?? fs.readFileSync(path.join(IMAGES, image)));
    await query(
        `INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, created_by, status, discarded_reason, discarded_at)
         VALUES ($1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'Discarded' THEN 'test' END,
                 CASE WHEN $5::text = 'Discarded' THEN now() END)`,
        [jobId, docType, key, AGENT, status],
    );
    return { jobId, key };
}

const jobRow = async (jobId) =>
    (await query("SELECT * FROM onboarding_job WHERE job_id = $1", [jobId])).rows[0];
const auditRows = async (jobId) =>
    (
        await query(
            "SELECT crud_action, attribute_name, before_value, after_value, agent_id FROM audit_log WHERE entity_id = $1 ORDER BY date_time, attribute_name",
            [jobId],
        )
    ).rows;

test.after(() => closePool());

test("migration: onboarding_job exists in the documents schema", async () => {
    const { rows } = await query(
        "SELECT table_schema FROM information_schema.tables WHERE table_name = 'onboarding_job'",
    );
    assert.deepEqual(rows, [{ table_schema: "documents" }]);
});

test("happy path: Open job + image in S3 -> ExtractionPending -> ExtractionReady with extracted_fields", async () => {
    const { jobId, key } = await newJob();

    const result = await runExtraction(BUCKET, key);

    assert.deepEqual(result, { outcome: "ExtractionReady", jobId });
    const job = await jobRow(jobId);
    assert.equal(job.status, "ExtractionReady");
    assert.equal(job.overall_confidence, "94.03");
    assert.equal(job.extracted_fields.idNumber.value, "S1234567D");
    assert.equal(job.extracted_fields.idNumber.confidence, 99.93);
    assert.ok(job.updated_at > job.created_at);

    const audit = await auditRows(jobId);
    const extraction = audit.filter((a) => a.attribute_name === "extraction");
    assert.equal(extraction.length, 1);
    const { extractedAt, ...rest } = JSON.parse(extraction[0].after_value);
    assert.deepEqual(rest, { uploadedBy: AGENT, confidenceScore: 94.03, status: "ExtractionReady" });
    assert.ok(!Number.isNaN(Date.parse(extractedAt)));
    assert.deepEqual(
        audit
            .filter((a) => a.attribute_name !== "extraction")
            .map((a) => `${a.attribute_name}: ${a.before_value} -> ${a.after_value}`)
            .sort(),
        [
            "overall_confidence: null -> 94.03",
            "status: ExtractionPending -> ExtractionReady",
            "status: Open -> ExtractionPending",
        ],
    );
    assert.ok(audit.every((a) => a.crud_action === "Update" && a.agent_id === "system:extraction"));
    assert.ok(!JSON.stringify(audit).includes("S1234567D"), "audit must not contain the ID number");
});

test("passport the printed page agrees with -> ExtractionReady with the draft kept", async () => {
    const { jobId, key } = await newJob({ docType: "Passport", image: "passport-specimen.png" });

    assert.equal((await runExtraction(BUCKET, key)).outcome, "ExtractionReady");

    const job = await jobRow(jobId);
    assert.equal(job.status, "ExtractionReady");
    assert.ok(Number(job.overall_confidence) >= 90);
    assert.equal(job.extracted_fields.passportNumber.value, "L898902C3");
});

test("a Discarded job is skipped and left unchanged", async () => {
    const { jobId, key } = await newJob({ status: "Discarded" });
    const before = await jobRow(jobId);

    assert.equal((await runExtraction(BUCKET, key)).outcome, "skipped");

    assert.deepEqual(await jobRow(jobId), before);
    assert.deepEqual(await auditRows(jobId), []);
});

test("an unsupported file type ends in ManualReview with extraction_error set", async () => {
    const { jobId, key } = await newJob({ bytes: Buffer.from("not an image") });

    assert.equal((await runExtraction(BUCKET, key)).outcome, "ManualReview");

    const job = await jobRow(jobId);
    assert.equal(job.status, "ManualReview");
    assert.match(job.extraction_error, /Unsupported file type/);
    assert.equal(job.extracted_fields, null);
});

test("a temporary error on the third attempt falls back to ManualReview with the error", async () => {
    const { jobId, key } = await newJob();
    const deps = {
        ...defaultDeps(),
        detectDocumentText: async () => {
            throw Object.assign(new Error("simulated"), { name: "ThrottlingException" });
        },
    };

    await assert.rejects(runExtraction(BUCKET, key, { deps, receiveCount: 1 }), { name: "ThrottlingException" });
    assert.equal((await jobRow(jobId)).status, "ExtractionPending");

    const third = await runExtraction(BUCKET, key, { deps, receiveCount: 3 });

    assert.equal(third.outcome, "ManualReview");
    const job = await jobRow(jobId);
    assert.equal(job.status, "ManualReview");
    assert.equal(job.extraction_error, "Extraction failed after 3 attempts (ThrottlingException)");
});

test("the same event twice: no errors and no duplicate audit entries", async () => {
    const { jobId, key } = await newJob();
    await runExtraction(BUCKET, key);
    const firstAudit = await auditRows(jobId);

    const second = await runExtraction(BUCKET, key);

    assert.equal(second.outcome, "skipped");
    assert.equal((await auditRows(jobId)).length, firstAudit.length);
});

test("single transaction: if the audit write fails, Postgres rolls back the draft and status too", async () => {
    const { jobId, key } = await newJob();
    let calls = 0;
    const deps = {
        ...defaultDeps(),
        auditChanges: async (tx, entry) => {
            calls += 1;
            if (calls === 2) throw new Error("audit insert failed");
            return auditChanges(tx, entry);
        },
    };

    await assert.rejects(runExtraction(BUCKET, key, { deps }), /audit insert failed/);

    const job = await jobRow(jobId);
    assert.equal(job.status, "ExtractionPending");
    assert.equal(job.extracted_fields, null);
    assert.equal(job.overall_confidence, null);
    assert.deepEqual(
        (await auditRows(jobId)).map((a) => a.attribute_name),
        ["status"],
        "only the earlier ExtractionPending entry is committed",
    );
});
