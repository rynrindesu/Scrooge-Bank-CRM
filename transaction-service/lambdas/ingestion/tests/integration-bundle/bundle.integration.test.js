"use strict";

/**
 * Runs the PACKAGED Lambda (dist/index.js) for real, as a separate program, against local services:
 *   - the bundle is copied to a temporary folder outside the repo, so it cannot borrow anything from node_modules;
 *   - it connects over SFTP to the local container (a real SSH connection, which exercises ssh2 without its native
 *     add-ons), stages files in the local S3 (MinIO), and saves to a temporary PostgreSQL container that is built from the team's
 *     infrastructure/sql/setup-schemas.sql plus our migrations, with the Lambda logging in as transactions_svc;
 *   - it is started the way a developer would start it: scripts/invoke-local.js --bundle.
 *
 * Start the containers first (the temporary database starts and stops by itself):
 *   npm run sftp:up --workspace @crm/ingestion
 *   npm run s3:up   --workspace @crm/ingestion
 *   npm run test:bundle --workspace @crm/ingestion       (builds dist/ first, then verifies it, then runs this)
 *
 * Do not run it at the same time as test:integration:s3 or test:e2e: they share one MinIO bucket.
 * BUNDLE_NODE=/path/to/node runs the bundle with another Node (for example Node 20).
 * It never touches any PostgreSQL that is already running.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { Client } = require("pg");
const { startIsolatedPostgres, containerExists } = require("../integration-db/isolated-postgres");
const { adminClient, waitForMinio, listKeys, emptyBucket, readObject, ENDPOINT, BUCKET, ACCESS_KEY, SECRET_KEY } = require("../integration-s3/minio");
const { copyDistToTemp, removeTempCopy } = require("../../scripts/verify-bundle");
const { psqlScriptToSql } = require("./psql-script");

const LAMBDA_DIR = path.resolve(__dirname, "..", "..");
const REPO = path.resolve(LAMBDA_DIR, "..", "..", "..");
const SQL_DIR = path.join(REPO, "infrastructure", "sql");
const MIGRATIONS = path.join(REPO, "transaction-service", "migrations");
const OUTBOUND = path.join(LAMBDA_DIR, "tests", "integration", "fixtures", "outbound");
const ACCOUNTS_FIXTURE = path.join(LAMBDA_DIR, "tests", "fixtures", "accounts.json");
const INVOKE = path.join(LAMBDA_DIR, "scripts", "invoke-local.js");
const NODE = process.env.BUNDLE_NODE || process.execPath;

const SFTP_HOST = "127.0.0.1";
const SFTP_PORT = Number(process.env.LOCAL_SFTP_PORT || 22);
const SFTP_PASSWORD = "change-me-local-only"; // must match local/docker-compose.sftp.yml

const key = (name) => `raw/transactions/${name.slice(13, 17)}/${name.slice(17, 19)}/${name.slice(19, 21)}/${name}`;
const fixture = (name) => fs.readFileSync(path.join(OUTBOUND, name));
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
// The files the Lambda processes on a first run. transactions_20261003.csv is a copy of 20261001's bytes (skipped).
const FIRST_RUN_FILES = ["transactions_20260930.csv", "transactions_20261001.csv", "transactions_20261002.csv", "transactions_20261004.csv", "transactions_20261005.csv"];

let server;
let bundle; // { root, dist }
const s3 = adminClient();

async function withClient(user, fn) {
    const client = new Client({ host: server.host, port: server.port, user, database: "postgres" });
    await client.connect();
    try {
        return await fn(client);
    } finally {
        await client.end();
    }
}
const admin = (sql) => withClient("postgres", (c) => c.query(sql));

/**
 * The team's setup SQL is written for psql: it includes another file with \ir and reads passwords with \getenv and
 * :'name'. The pg driver runs plain SQL only, so this puts the text of included files in place, and gives every
 * \getenv variable the local development password "localdev" (the password the Lambda below logs in with).
 */
function readPsqlFile(name, seen = new Set()) {
    if (seen.has(name)) throw new Error(`${name} includes itself`);
    let text = fs.readFileSync(path.join(SQL_DIR, name), "utf8");
    text = text.replace(/^\\ir\s+(\S+)\s*$/gm, (_, file) => readPsqlFile(file, new Set([...seen, name])));
    const variables = new Set();
    text = text.replace(/^\\getenv\s+(\w+)\s+\w+\s*$/gm, (_, variable) => (variables.add(variable), ""));
    return text.replace(/:'(\w+)'/g, (whole, variable) => (variables.has(variable) ? "'localdev'" : whole));
}

/** The bundle as a separate program with an almost empty environment: only what the Lambda is configured with. */
function invoke(args = [], envOverrides = {}) {
    const env = {
        PATH: process.env.PATH,
        SERVICE_NAME: "transaction-service",
        LOG_LEVEL: "info",
        DB_HOST: server.host,
        DB_PORT: String(server.port),
        DB_NAME: "postgres",
        DB_SCHEMA: "transactions",
        DB_POOL_MAX: "1",
        DB_SECRET_ARN: "local:DB_SECRET_JSON",
        DB_SECRET_JSON: JSON.stringify({ username: "transactions_svc", password: "localdev" }),
        SFTP_SECRET_ARN: "local:SFTP_SECRET_JSON",
        SFTP_SECRET_JSON: JSON.stringify({ host: SFTP_HOST, port: SFTP_PORT, username: "crmfeed", password: SFTP_PASSWORD }),
        ACCOUNT_LOOKUP_MODE: "stub",
        ACCOUNTS_FIXTURE_PATH: ACCOUNTS_FIXTURE,
        RAW_BUCKET: BUCKET,
        S3_ENDPOINT: ENDPOINT,
        AWS_ACCESS_KEY_ID: ACCESS_KEY,
        AWS_SECRET_ACCESS_KEY: SECRET_KEY,
        AWS_REGION: "ap-southeast-1",
        ...envOverrides,
    };
    const run = spawnSync(NODE, [INVOKE, "--bundle", "--dist", bundle.dist, ...args], { cwd: bundle.root, env, encoding: "utf8", timeout: 120000 });
    const logs = (run.stdout || "")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line));
    return { status: run.status, stdout: run.stdout || "", stderr: run.stderr || "", logs };
}

async function waitForSshServer(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    const attempt = () =>
        new Promise((resolve) => {
            const socket = net.connect({ host: SFTP_HOST, port: SFTP_PORT });
            let banner = "";
            const finish = (ok) => (socket.destroy(), resolve(ok));
            socket.setTimeout(2000, () => finish(false));
            socket.on("error", () => finish(false));
            socket.on("data", (chunk) => {
                banner += chunk.toString("latin1");
                if (banner.includes("SSH-")) finish(true);
            });
        });
    while (Date.now() < deadline) {
        if (await attempt()) return;
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`No SFTP server answered on ${SFTP_HOST}:${SFTP_PORT}. Start the local container first:\n  npm run sftp:up --workspace @crm/ingestion`);
}

// Batches and audit entries for unsupported file names (the stray files in the fixture folder) are left out of
// these helpers, so the counts and lists below are about the transaction files.
const NOT_UNSUPPORTED = "COALESCE(error_message, '') NOT LIKE 'Unsupported file name or format:%'";
const batches = async () =>
    (await admin(`SELECT * FROM transactions.ingestion_batch WHERE ${NOT_UNSUPPORTED} ORDER BY source_file NULLS FIRST, created_at`)).rows;
const counts = async () => {
    const one = async (table, where = "TRUE") => (await admin(`SELECT count(*)::int AS n FROM transactions.${table} WHERE ${where}`)).rows[0].n;
    return {
        batches: await one("ingestion_batch", NOT_UNSUPPORTED),
        transactions: await one("transaction"),
        audits: await one("audit_log", "after_value NOT LIKE '%Unsupported file name or format:%'"),
    };
};

test.before(async () => {
    assert.ok(fs.existsSync(path.join(LAMBDA_DIR, "dist", "index.js")), "dist/index.js is missing: run `npm run build --workspace @crm/ingestion` first (npm run test:bundle does it)");
    await waitForSshServer();
    await waitForMinio(s3);
    await emptyBucket(s3);

    server = await startIsolatedPostgres();
    assert.notEqual(server.port, 5432);
    await withClient("postgres", async (client) => {
        // Both are psql scripts (\ir, \getenv), so they are converted to plain SQL first.
        await client.query(psqlScriptToSql(path.join(SQL_DIR, "setup-schemas.sql")));
        await client.query(psqlScriptToSql(path.join(SQL_DIR, "local-passwords.sql")));
    });
    // The migrations run as the service's own user, as they must (otherwise the Lambda would not own its tables).
    await withClient("transactions_svc", async (client) => {
        for (const file of fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
            await client.query(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
        }
    });

    bundle = copyDistToTemp(path.join(LAMBDA_DIR, "dist"));
});

test.after(async () => {
    if (bundle) removeTempCopy(bundle.root);
    await emptyBucket(s3).catch(() => {});
    if (server) {
        const { containerName } = server;
        server.stop();
        assert.equal(containerExists(containerName), false, "the PostgreSQL container is gone");
    }
});

test("the bundle, run on its own, ingests the fixture files over a real SFTP connection", { timeout: 180000 }, async () => {
    const run = invoke();
    assert.equal(run.status, 0, `${run.stderr}\n${run.stdout.slice(-2000)}`);
    assert.match(run.stdout, /Handler finished without throwing/);

    // The SFTP connection really happened: the run listed the files on the server (valid names only).
    const found = run.logs.find((l) => l.message === "Transaction files found");
    assert.equal(found.fileCount, 6);
    // The only error logged is the wrong-header file being unreadable: a result for that file, not a system failure.
    assert.deepEqual(
        run.logs.filter((l) => l.level === "error").map((l) => [l.message, l.fileName, l.failureKind]),
        [["Transaction file could not be read", "transactions_20261002.csv", "invalid_file"]],
    );

    // S3: each file's original bytes, at the key made from the date in its name.
    assert.deepEqual(await listKeys(s3), FIRST_RUN_FILES.map(key).sort());
    for (const name of FIRST_RUN_FILES) assert.ok((await readObject(s3, key(name))).body.equals(fixture(name)), `${name} is stored byte for byte`);

    // PostgreSQL, with the Lambda connected as transactions_svc: one batch per file, same results as the source code gives.
    const rows = await batches();
    assert.deepEqual(rows.map((b) => [b.source_file, b.status]), [
        [key("transactions_20260930.csv"), "Successful"],
        [key("transactions_20261001.csv"), "PartiallySuccessful"],
        [key("transactions_20261002.csv"), "Failed"],
        [key("transactions_20261004.csv"), "Successful"],
        [key("transactions_20261005.csv"), "Successful"],
    ]);
    assert.deepEqual(rows.map((b) => b.checksum), FIRST_RUN_FILES.map((name) => sha256(fixture(name))));
    assert.deepEqual(rows.map((b) => [b.records_processed, b.records_accepted, b.records_rejected]), [[3, 3, 0], [14, 2, 12], [0, 0, 0], [0, 0, 0], [2, 2, 0]]);
    assert.ok(rows.every((b) => b.triggered_by === "EventDriven"));
    assert.deepEqual(await counts(), { batches: 5, transactions: 7, audits: 5 });

    // The copy of the first file was skipped, and nothing sensitive was printed.
    assert.deepEqual(run.logs.filter((l) => l.message === "File already ingested; skipped").map((l) => l.fileName), ["transactions_20261003.csv"]);
    assert.doesNotMatch(run.stdout + run.stderr, new RegExp(`${SFTP_PASSWORD}|${SECRET_KEY}|localdev`), "no credentials in the output");
    assert.doesNotMatch(run.stdout, /11111111-0000-4000|22222222-0000-4000|aaaaaaaa-aaaa|bbbbbbbb-bbbb/, "no transaction, client or account ids in the output");
});

test("an Admin re-run through the bundle skips what is already ingested and records who asked", { timeout: 180000 }, async () => {
    const before = await counts();
    const run = invoke(["--admin", "ops-admin-1"]);
    assert.equal(run.status, 0, `${run.stderr}\n${run.stdout.slice(-2000)}`);

    // Only the wrong-header file (a Failed batch saved nothing) is processed again; the others are skipped.
    assert.deepEqual(
        run.logs.filter((l) => l.message === "File already ingested; skipped").map((l) => l.fileName),
        ["transactions_20260930.csv", "transactions_20261001.csv", "transactions_20261003.csv", "transactions_20261004.csv", "transactions_20261005.csv"],
    );
    assert.deepEqual(await counts(), { batches: before.batches + 1, transactions: before.transactions, audits: before.audits + 1 });
    const again = (await batches()).filter((b) => b.triggered_by === "Admin");
    assert.deepEqual(again.map((b) => [b.source_file, b.status]), [[key("transactions_20261002.csv"), "Failed"]]);
    const audit = (await admin(`SELECT agent_id FROM transactions.audit_log WHERE entity_id = '${again[0].batch_id}'`)).rows;
    assert.deepEqual(audit.map((a) => a.agent_id), ["ops-admin-1"]);
});

test("a bad message is rejected by the bundle and nothing is ingested", { timeout: 60000 }, async () => {
    const before = await counts();
    const badEvent = path.join(bundle.root, "bad-event.json");
    fs.writeFileSync(badEvent, JSON.stringify({ Records: [{ messageId: "4b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c", body: JSON.stringify({ triggeredBy: "Cron" }) }] }));
    const run = invoke(["--event", badEvent]);
    assert.equal(run.status, 1, "the handler threw, so SQS would retry and eventually dead-letter it");
    // A bundle that could not even load would also exit with 1, so check the handler itself rejected the message.
    assert.ok(run.logs.some((l) => l.message === "Invalid ingestion message" && l.failureKind === "invalid_message"), "the handler logged the rejection");
    assert.match(run.stdout + run.stderr, /Handler threw InvalidMessageError \(VALIDATION_FAILED\)/);
    assert.deepEqual(await counts(), before);
});

test("when the database refuses the login, the bundle fails the run and logs only the error's name and code", { timeout: 180000 }, async () => {
    const before = await counts();
    // The situation of running against a PostgreSQL that has no transactions_svc role. (A refused connection is not used
    // here: the shared database code keeps retrying those for a minute, by design, to ride out an Aurora failover.)
    const run = invoke([], { DB_SECRET_JSON: JSON.stringify({ username: "no_such_role", password: "x" }) });

    assert.equal(run.status, 1, "the run could not even record its failure, so SQS would retry");
    const logged = run.logs.find((l) => l.message === "Ingestion processing failed");
    assert.equal(logged.failureKind, "processing");
    assert.ok(logged.errorName, "the error's name is logged");
    assert.equal(logged.errorCode, "28000");
    assert.ok(!("error" in logged), "no error object, so no message or stack trace");
    assert.doesNotMatch(run.stdout + run.stderr, /does not exist|no_such_role|at async|at process\.|dist\/index\.js:\d+/, "no error text, role name, stack trace or file paths");
    assert.deepEqual(await counts(), before, "nothing was written");
});
