"use strict";
/**
 * Runs the Lambda handler locally with a fake SQS -> S3 event, against test-env/.
 * Start test-env first (npm run test-env:up) and copy .env.example to .env.
 *
 *   # an Open job you inserted with SQL, whose image you uploaded to that key
 *   node --env-file=.env scripts/invoke-local.js onboarding/<jobId>/front.jpg
 *
 *   # or: create an Open job, upload the image, then invoke
 *   node --env-file=.env scripts/invoke-local.js --new NRIC fixtures/images/nric-specimen-front.png
 *
 * Prints the job's resulting status and confidence, never the extracted values.
 */
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { logger, query, closePool } = require("@crm/shared");
const { handler } = require("../src/handler");
const { getClient } = require("../src/s3");
const { getSettings } = require("../src/settings");

const LOCAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

function fakeEvent(bucket, key, receiveCount = 1) {
    const s3Event = {
        Records: [
            {
                eventSource: "aws:s3",
                eventName: "ObjectCreated:Put",
                s3: { bucket: { name: bucket }, object: { key: encodeURIComponent(key).replace(/%2F/g, "/") } },
            },
        ],
    };
    return {
        Records: [
            {
                messageId: randomUUID(),
                body: JSON.stringify(s3Event),
                attributes: { ApproximateReceiveCount: String(receiveCount) },
                eventSource: "aws:sqs",
            },
        ],
    };
}

async function createJob(docType, imagePath) {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    const jobId = randomUUID();
    const key = `onboarding/${jobId}/front.jpg`;
    await getClient().send(
        new PutObjectCommand({ Bucket: getSettings().documentsBucket, Key: key, Body: fs.readFileSync(imagePath) }),
    );
    await query(
        "INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, created_by) VALUES ($1, $2, $3, $4)",
        [jobId, docType, key, LOCAL_AGENT_ID],
    );
    return key;
}

async function main(args) {
    const bucket = getSettings().documentsBucket;
    if (!bucket) throw new Error("DOCUMENTS_BUCKET is not set (run with --env-file=.env)");
    let key = args[0];
    if (key === "--new") {
        if (!["NRIC", "Passport"].includes(args[1]) || !args[2]) {
            throw new Error("Usage: invoke-local.js --new <NRIC|Passport> <image file>");
        }
        key = await createJob(args[1], args[2]);
    }
    if (!key) throw new Error("Usage: invoke-local.js <s3 key> | --new <NRIC|Passport> <image file>");

    await handler(fakeEvent(bucket, key), { awsRequestId: `local-${randomUUID()}` });

    const jobId = key.split("/")[1];
    const { rows } = await query(
        "SELECT status, overall_confidence, extraction_error FROM onboarding_job WHERE job_id = $1",
        [jobId],
    );
    logger.info("Local invoke finished", { jobId, ...rows[0] });
}

main(process.argv.slice(2))
    .catch((err) => {
        logger.error("Local invoke failed", err);
        process.exitCode = 1;
    })
    .finally(() => closePool());
