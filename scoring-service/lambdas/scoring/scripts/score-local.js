"use strict";
/**
 * npm run score:local: one scheduled scoring run against the local stack, for manual testing.
 * Scores pages in this process instead of queueing them on SQS. Uses scoring-service/.env
 * (shared local Postgres on 5432 + the service login), the local client, transaction and
 * interaction services, and stub reasoning (no Bedrock call). Creates real scores and
 * System follow-up tasks for High clients, like the Lambda in AWS.
 */
const path = require("node:path");
const { randomUUID } = require("node:crypto");

process.loadEnvFile(path.join(__dirname, "..", "..", "..", ".env"));
Object.assign(process.env, {
    SIGNALS_SOURCE: "api",
    COMPLAINT_SOURCE: "api",
    REASONING_SOURCE: "stub",
    TASK_MODE: "api",
    CLIENT_SERVICE_URL: process.env.LOCAL_CLIENT_SERVICE_URL || "http://localhost:3002",
    TRANSACTION_SERVICE_URL: process.env.LOCAL_TRANSACTION_SERVICE_URL || "http://localhost:3003",
    INTERACTION_SERVICE_URL: process.env.LOCAL_INTERACTION_SERVICE_URL || "http://localhost:3005",
    SCORING_QUEUE_URL: "local://in-process", // not used: pages are scored below
    DB_POOL_MAX: "2",
});

const { createHandler } = require("../src/handler");
const { scorePage, defaultDeps } = require("../src/run");

async function main() {
    const deps = defaultDeps();
    deps.sendPages = async (runId, pages) => {
        for (const page of pages) await scorePage({ type: "page", runId, page }, deps);
    };
    const record = { messageId: randomUUID(), body: JSON.stringify({ type: "run", triggeredBy: "Scheduled" }) };
    await createHandler({ deps })({ Records: [record] });
    console.log("Scoring run finished");
}

main().then(() => process.exit(0), (err) => {
    console.error("Scoring run failed:", err.message, err.details ? JSON.stringify(err.details) : "");
    process.exit(1);
});
