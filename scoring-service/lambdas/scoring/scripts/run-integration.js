"use strict";
/**
 * npm run test:integration: starts test-env/ (Postgres) in Docker, runs tests/integration against
 * it, then stops and wipes it, even if tests fail. Needs Docker Desktop running.
 * Pass --keep to leave the container up afterwards.
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const COMPOSE = ["compose", "-f", path.join(ROOT, "test-env", "docker-compose.yml")];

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
        process.stderr.write("Could not start test-env (is Docker Desktop running, and is port 5433 free?)\n");
        process.exitCode = 1;
        return;
    }
    let status = 1;
    try {
        status = run(process.execPath, ["--test", "tests/integration/*.test.js"], { ...process.env, ...TEST_ENV });
    } finally {
        if (!keep) run("docker", [...COMPOSE, "down", "-v"]);
    }
    process.exitCode = status;
}

main();
