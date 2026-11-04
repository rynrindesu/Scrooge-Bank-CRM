"use strict";
/**
 * Local stand-in for the S3 -> SQS trigger: watches for Open onboarding jobs whose
 * ID image has been uploaded to the local S3, and runs the Lambda handler on each,
 * the same way invoke-local.js does. Lets the frontend demo run end to end locally.
 * Start test-env first (npm run test-env:up) and copy .env.example to .env.
 *
 *   node --env-file=.env scripts/watch-local.js     (Ctrl+C to stop)
 *
 * The handler claims a job (Open -> ExtractionPending) before extracting, so a job
 * is never extracted twice. Logs job IDs and statuses, never the extracted values.
 */
const { randomUUID } = require("node:crypto");
const { HeadObjectCommand } = require("@aws-sdk/client-s3");
const { logger, query, closePool } = require("@crm/shared");
const { handler } = require("../src/handler");
const { getClient } = require("../src/s3");
const { getSettings } = require("../src/settings");

const POLL_MS = Number(process.env.WATCH_POLL_MS) || 2000;
const MAX_ATTEMPTS = 3;
const attempts = new Map();
let stopping = false;

function sqsEvent(bucket, key) {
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
                attributes: { ApproximateReceiveCount: "1" },
                eventSource: "aws:sqs",
            },
        ],
    };
}

async function uploaded(bucket, key) {
    try {
        await getClient().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
    } catch (err) {
        if (err.$metadata?.httpStatusCode === 404 || err.name === "NotFound") return false;
        throw err;
    }
}

async function poll(bucket) {
    const { rows } = await query(
        "SELECT job_id, s3_object_key, updated_at FROM onboarding_job WHERE status = 'Open' AND s3_object_key IS NOT NULL ORDER BY created_at",
    );
    for (const { job_id: jobId, s3_object_key: key, updated_at: updatedAt } of rows) {
        // An agent's retry moves the job back to Open with a new updated_at, which starts a new count.
        const run = `${jobId}:${updatedAt.toISOString()}`;
        if ((attempts.get(run) || 0) >= MAX_ATTEMPTS) continue;
        if (!(await uploaded(bucket, key))) continue;
        attempts.set(run, (attempts.get(run) || 0) + 1);
        logger.info("Upload found, running extraction", { jobId });
        try {
            await handler(sqsEvent(bucket, key), { awsRequestId: `watch-${randomUUID()}` });
            const { rows: after } = await query(
                "SELECT status, overall_confidence, extraction_error FROM onboarding_job WHERE job_id = $1",
                [jobId],
            );
            logger.info("Extraction finished", { jobId, ...after[0] });
        } catch (err) {
            logger.error("Extraction failed", { jobId, attempt: attempts.get(run), err });
        }
    }
}

async function main() {
    const bucket = getSettings().documentsBucket;
    if (!bucket) throw new Error("DOCUMENTS_BUCKET is not set (run with --env-file=.env)");
    logger.info("Watching for onboarding uploads", { bucket, pollMs: POLL_MS });
    while (!stopping) {
        try {
            await poll(bucket);
        } catch (err) {
            logger.error("Poll failed (is test-env running?)", err);
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
}

process.on("SIGINT", () => {
    stopping = true;
});

main()
    .catch((err) => {
        logger.error("Watcher stopped", err);
        process.exitCode = 1;
    })
    .finally(() => closePool());
