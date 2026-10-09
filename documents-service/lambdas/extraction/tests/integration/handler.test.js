"use strict";
/**
 * The Lambda entry point end to end: a fake SQS -> S3 event through the handler,
 * and the esbuild bundle (dist/index.js) running on its own, outside the repo, with
 * no node_modules. run-integration.js builds dist/ before these tests run.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { query, closePool } = require("@crm/shared");
const { handler } = require("../../src/handler");
const { getClient } = require("../../src/s3");

const ROOT = path.join(__dirname, "..", "..");
const BUCKET = process.env.DOCUMENTS_BUCKET;

async function newOpenJob() {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    const jobId = randomUUID();
    const key = `onboarding/${jobId}/front.jpg`;
    const image = fs.readFileSync(path.join(ROOT, "fixtures", "images", "nric-specimen-front.png"));
    await getClient().send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: image }));
    await query("INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, created_by) VALUES ($1, 'NRIC', $2, $3)", [
        jobId,
        key,
        randomUUID(),
    ]);
    return { jobId, key };
}

function sqsS3Event(key) {
    const body = { Records: [{ s3: { bucket: { name: BUCKET }, object: { key } } }] };
    return { Records: [{ body: JSON.stringify(body), attributes: { ApproximateReceiveCount: "1" } }] };
}

const statusOf = async (jobId) =>
    (await query("SELECT status FROM onboarding_job WHERE job_id = $1", [jobId])).rows[0].status;

test.after(() => closePool());

test("handler with a fake S3 event moves an Open job to ExtractionReady", async () => {
    const { jobId, key } = await newOpenJob();
    await handler(sqsS3Event(key), { awsRequestId: "integration-test" });
    assert.equal(await statusOf(jobId), "ExtractionReady");
});

test("bundle: dist/index.js runs on its own, without the repo's node_modules", async () => {
    const bundle = path.join(ROOT, "dist", "index.js");
    assert.ok(fs.existsSync(bundle), "run `npm run build` first (run-integration.js does)");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crm-extraction-bundle-"));
    fs.copyFileSync(bundle, path.join(dir, "index.js"));
    const { jobId, key } = await newOpenJob();

    const script = `require("./index.js").handler(JSON.parse(process.argv[1]), { awsRequestId: "bundle-test" })
        .then(() => process.exit(0), (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });`;
    const result = spawnSync(process.execPath, ["-e", script, JSON.stringify(sqsS3Event(key))], {
        cwd: dir,
        env: {
            ...process.env,
            NODE_PATH: "",
            TEXTRACT_FIXTURE_DIR: path.join(ROOT, "fixtures", "textract"),
        },
        encoding: "utf8",
    });
    fs.rmSync(dir, { recursive: true, force: true });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(await statusOf(jobId), "ExtractionReady");
});
