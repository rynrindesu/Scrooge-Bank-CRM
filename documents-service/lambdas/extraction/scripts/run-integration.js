"use strict";
/**
 * npm run test:integration: builds dist/, starts test-env/ (Postgres + S3Mock) in Docker, runs
 * tests/integration against it, then stops and wipes it, even if tests fail.
 * Needs Docker Desktop running. Pass --keep to leave the containers up afterwards.
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { logger } = require("@crm/shared");
const { build } = require("./build");

const ROOT = path.join(__dirname, "..");
const COMPOSE = ["compose", "-f", path.join(ROOT, "test-env", "docker-compose.yml")];

const TEST_ENV = {
    SERVICE_NAME: "documents-service",
    AWS_REGION: "ap-southeast-1",
    LOG_LEVEL: "warn",
    DB_HOST: "localhost",
    DB_PORT: "5432",
    DB_NAME: "postgres",
    DB_SCHEMA: "documents",
    DB_POOL_MAX: "1",
    DB_SECRET_ARN: "local:DB_SECRET_JSON",
    DB_SECRET_JSON: JSON.stringify({ username: "documents_svc", password: "localdev" }),
    DOCUMENTS_BUCKET: "crm-client-documents-local",
    S3_ENDPOINT: "http://localhost:9090",
    S3_ACCESS_KEY_ID: "local",
    S3_SECRET_ACCESS_KEY: "local",
    TEXTRACT_MODE: "fixture",
    EXTRACTION_CONFIDENCE_THRESHOLD: "90",
};

function run(cmd, args, env = process.env) {
    return spawnSync(cmd, args, { stdio: "inherit", cwd: ROOT, env }).status;
}

async function waitForS3(url, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            if ((await fetch(url)).ok) return;
        } catch {
            // not up yet
        }
        await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`S3 stand-in did not start at ${url}`);
}

async function main() {
    const keep = process.argv.includes("--keep");
    // The bundle test runs dist/index.js, so build it first.
    build();
    if (run("docker", [...COMPOSE, "up", "-d", "--wait"]) !== 0) {
        throw new Error("Could not start test-env (is Docker Desktop running, and are ports 5432/9090 free?)");
    }
    let status = 1;
    try {
        await waitForS3(TEST_ENV.S3_ENDPOINT);
        status = run(process.execPath, ["--test", "tests/integration/**/*.test.js"], { ...process.env, ...TEST_ENV });
    } finally {
        if (!keep) run("docker", [...COMPOSE, "down", "-v"]);
    }
    process.exitCode = status;
}

main().catch((err) => {
    logger.error("Integration tests could not run", err);
    process.exitCode = 1;
});
