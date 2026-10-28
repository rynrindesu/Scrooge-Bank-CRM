"use strict";
/**
 * npm run test:integration: starts lambdas/scoring/test-env (Postgres) in Docker, runs tests/integration against
 * it, then stops and wipes it, even if tests fail. Needs Docker Desktop running.
 * Pass --keep to leave the container up afterwards.
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
// The crm-scoring Lambda's test database: the team's setup SQL plus scoring-service/migrations.
const TEST_ENV_DIR = path.join(ROOT, "lambdas", "scoring", "test-env");
const COMPOSE = ["compose", "-f", path.join(TEST_ENV_DIR, "docker-compose.yml")];

const TEST_ENV = {
    SERVICE_NAME: "scoring-service",
    AWS_REGION: "ap-southeast-1",
    LOG_LEVEL: "warn",
    DB_HOST: "localhost",
    DB_PORT: "5433",
    DB_NAME: "postgres",
    DB_SCHEMA: "scoring",
    DB_POOL_MAX: "1",
    DB_SECRET_ARN: "local:DB_SECRET_JSON",
    DB_SECRET_JSON: JSON.stringify({ username: "scoring_svc", password: "localdev" }),
};

function run(cmd, args, env = process.env) {
    return spawnSync(cmd, args, { stdio: "inherit", cwd: ROOT, env }).status;
}

function main() {
    const keep = process.argv.includes("--keep");
    if (run("docker", [...COMPOSE, "up", "-d", "--wait"]) !== 0) {
        process.stderr.write("Could not start lambdas/scoring/test-env (is Docker Desktop running, and is port 5433 free?)\n");
        process.exitCode = 1;
        return;
    }
    let status = 1;
    try {
        // One file at a time: they share the database, and actions.test.js empties the scoring tables.
        status = run(process.execPath, ["--test", "--test-concurrency=1", "tests/integration/*.test.js"], { ...process.env, ...TEST_ENV });
    } finally {
        if (!keep) run("docker", [...COMPOSE, "down", "-v"]);
    }
    process.exitCode = status;
}

main();
