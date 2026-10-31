"use strict";
/**
 * End-to-end test of the ingestion run with REAL services, all local and throwaway:
 *
 *   SFTP        the atmoz/sftp container serving tests/integration/fixtures/outbound   (npm run sftp:up)
 *   S3          the local MinIO container, bucket crm-ingestion-raw-local               (npm run s3:up)
 *   PostgreSQL  an isolated PostgreSQL 16 container this test starts and removes itself (needs Docker), with the real migrations
 *
 * Everything is the production code with its production defaults: credentials from the secret, the real SFTP client,
 * the real checksum and duplicate queries, the real S3 adapter and the real transactional save. Only the clock is
 * fixed, and the account lookup reads the temporary fixture in tests/fixtures (ACCOUNT_LOOKUP_MODE=stub).
 *
 *   npm run test:e2e --workspace @crm/ingestion
 *
 * THE audit_log TABLE BELOW IS A TEST-ONLY STAND-IN for the database team's table (see ingestion-persistence.integration.test.js).
 * This test never connects to, or changes, any PostgreSQL that is already running, such as one on port 5432.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resetConfigForTests } = require("@crm/shared/config");
const { createLogger } = require("@crm/shared/logging");
const { query, closePool } = require("@crm/shared/db");
const { createProcessMessage } = require("../../src/ingest");
const { AccountLookupError } = require("../../src/errors");
const { startIsolatedPostgres, containerExists } = require("../integration-db/isolated-postgres");
const { adminClient, waitForMinio, listKeys, emptyBucket, readObject, useLocalS3Env } = require("../integration-s3/minio");

const SFTP_HOST = "127.0.0.1";
const SFTP_PORT = Number(process.env.LOCAL_SFTP_PORT || 22);
const SFTP_PASSWORD = "change-me-local-only"; // must match local/docker-compose.sftp.yml
const OUTBOUND = path.join(__dirname, "..", "integration", "fixtures", "outbound");
const ACCOUNTS_FIXTURE = path.join(__dirname, "..", "fixtures", "accounts.json");
const MIGRATIONS = path.resolve(__dirname, "../../../../migrations");
const NOW = new Date("2026-10-06T12:00:00Z"); // after every fixture date
const MESSAGE = { triggeredBy: "EventDriven", requestedBy: null, requestId: "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c" };

const fixture = (name) => fs.readFileSync(path.join(OUTBOUND, name));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const key = (name) => `raw/transactions/${name.slice(13, 17)}/${name.slice(17, 19)}/${name.slice(19, 21)}/${name}`;

/** The keys of every file the run stages in the first run: all valid names except the copy, which is skipped. */
const FIRST_RUN_FILES = [
    "transactions_20260930.csv", // valid                                  -> Successful
    "transactions_20261001.csv", // mixed valid and invalid rows           -> PartiallySuccessful
    "transactions_20261002.csv", // wrong header                           -> Failed
    // transactions_20261003.csv is byte for byte the first file, so it is skipped
    "transactions_20261004.csv", // header only                            -> Successful, no records
    "transactions_20261005.csv", // valid, BOM + CRLF                      -> Successful
];

const ENV_NAMES = [
    "DB_HOST", "DB_PORT", "DB_NAME", "DB_SCHEMA", "DB_SECRET_ARN", "DB_SECRET_JSON", "DB_POOL_MAX", "DB_SSL",
    "SFTP_SECRET_ARN", "SFTP_SECRET_JSON", "ACCOUNT_LOOKUP_MODE", "ACCOUNTS_FIXTURE_PATH",
];
let server;
let savedEnv;
let restoreS3Env;
const s3 = adminClient();

function capture() {
    const lines = [];
    const logger = createLogger({ service: "e2e-test", write: (l) => lines.push(JSON.parse(l)) });
    return { logger, lines };
}

/** An ingestion run exactly as the Lambda builds it from its environment; only the clock (and optionally the lookup) is replaced. */
function lambdaRun(options = {}) {
    const { logger, lines } = capture();
    const processMessage = createProcessMessage({ now: () => NOW, logger, ...options });
    return { run: () => processMessage(MESSAGE), lines };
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
// these helpers, so the counts and lists below are about the transaction files. The test at the end covers them.
const NOT_UNSUPPORTED = "COALESCE(error_message, '') NOT LIKE 'Unsupported file name or format:%'";
async function counts() {
    const one = async (table, where = "TRUE") => (await query(`SELECT count(*)::int AS n FROM transactions.${table} WHERE ${where}`)).rows[0].n;
    return {
        batches: await one("ingestion_batch", NOT_UNSUPPORTED),
        transactions: await one("transaction"),
        audits: await one("audit_log", "after_value NOT LIKE '%Unsupported file name or format:%'"),
    };
}
const batches = async () => (await query(`SELECT * FROM transactions.ingestion_batch WHERE ${NOT_UNSUPPORTED} ORDER BY source_file NULLS FIRST, created_at, status`)).rows;

test.before(async () => {
    await waitForSshServer();
    await waitForMinio(s3);
    server = await startIsolatedPostgres();
    assert.notEqual(server.port, 5432);

    savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
    Object.assign(process.env, {
        DB_HOST: server.host,
        DB_PORT: String(server.port),
        DB_NAME: "postgres",
        DB_SCHEMA: "transactions",
        DB_SECRET_ARN: "local:DB_SECRET_JSON",
        DB_SECRET_JSON: JSON.stringify({ username: "postgres", password: "unused-with-trust-auth" }),
        DB_POOL_MAX: "1",
        SFTP_SECRET_ARN: "local:SFTP_SECRET_JSON",
        SFTP_SECRET_JSON: JSON.stringify({ host: SFTP_HOST, port: SFTP_PORT, username: "crmfeed", password: SFTP_PASSWORD }),
        ACCOUNT_LOOKUP_MODE: "stub",
        ACCOUNTS_FIXTURE_PATH: ACCOUNTS_FIXTURE,
    });
    delete process.env.DB_SSL;
    resetConfigForTests();

    await query("CREATE SCHEMA transactions");
    for (const file of fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
        await query(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
    }
    await query(`
        CREATE TABLE transactions.audit_log (
            log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), crud_action text NOT NULL, entity_id text NOT NULL,
            attribute_name text, before_value text, after_value text, agent_id text NOT NULL,
            date_time timestamptz NOT NULL DEFAULT now())`);
});

test.beforeEach(async () => {
    restoreS3Env = useLocalS3Env();
    await query("TRUNCATE transactions.transaction, transactions.ingestion_batch, transactions.audit_log");
    await emptyBucket(s3);
});
test.afterEach(() => restoreS3Env());

test.after(async () => {
    await emptyBucket(s3).catch(() => {});
    await closePool();
    for (const [name, value] of Object.entries(savedEnv || {})) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    resetConfigForTests();
    if (server) {
        const { containerName } = server;
        server.stop();
        assert.equal(containerExists(containerName), false, "the PostgreSQL container is gone");
    }
});

// ---------------------------------------------------------------------------------------------

test("first-time ingestion: every file is staged in S3 first, then saved with its batch, transactions and audit entry", { timeout: 120000 }, async () => {
    const { run, lines } = lambdaRun();
    await assert.doesNotReject(run());

    // S3: the original bytes, at the key made from each file's date. The copy and the decoys were not uploaded.
    assert.deepEqual(await listKeys(s3), FIRST_RUN_FILES.map(key).sort());
    for (const name of FIRST_RUN_FILES) {
        const stored = await readObject(s3, key(name));
        assert.ok(stored.body.equals(fixture(name)), `${name} is stored byte for byte`);
    }
    assert.ok((await readObject(s3, key("transactions_20261005.csv"))).body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), "the BOM survived");

    // PostgreSQL: one batch per processed file, pointing at its S3 object.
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
    assert.match(rows[2].error_message, /^The header must contain exactly these columns/);
    assert.equal(rows[1].error_message, null);
    assert.equal(rows[1].rejection_details.length, 12);
    assert.ok(rows.every((b) => b.triggered_by === "EventDriven"));

    assert.deepEqual(await counts(), { batches: 5, transactions: 7, audits: 5 });
    const audited = (await query(
        "SELECT entity_id, agent_id, after_value FROM transactions.audit_log WHERE after_value NOT LIKE '%Unsupported file name or format:%'",
    )).rows;
    assert.deepEqual(audited.map((a) => a.entity_id).sort(), rows.map((b) => b.batch_id).sort());
    assert.ok(audited.every((a) => a.agent_id === "system:ingestion"));
    const partial = audited.find((a) => a.entity_id === rows[1].batch_id);
    assert.deepEqual(JSON.parse(partial.after_value), {
        sourceFile: key("transactions_20261001.csv"),
        status: "PartiallySuccessful",
        recordsProcessed: 14,
        recordsAccepted: 2,
        recordsRejected: 12,
        startTime: rows[1].start_time.toISOString(),
        endTime: rows[1].end_time.toISOString(),
        errorMessage: null,
        rejections: rows[1].rejection_details, // 12 rejections, under the cap of 50, so the audit lists them all
        rejectionsTruncated: false,
    });
    assert.equal(rows[1].rejection_details.length, 12);

    // The copy was skipped, not rejected.
    const skipped = lines.filter((l) => l.message === "File already ingested; skipped");
    assert.deepEqual(skipped.map((l) => l.fileName), ["transactions_20261003.csv"]);

    // Nothing sensitive reached the logs.
    const logs = JSON.stringify(lines);
    assert.doesNotMatch(logs, new RegExp(`${SFTP_PASSWORD}|local-dev-minio-secret`), "no credentials");
    assert.doesNotMatch(logs, /11111111-0000-4000|22222222-0000-4000|aaaaaaaa-aaaa|bbbbbbbb-bbbb/, "no transaction, client or account ids");
});

test("running again: Successful and PartiallySuccessful files (and the copy) are skipped; only the Failed file is processed again", { timeout: 180000 }, async () => {
    await lambdaRun().run();
    assert.deepEqual(await counts(), { batches: 5, transactions: 7, audits: 5 });

    const second = lambdaRun();
    await second.run();

    // Skipped: the three Successful files, the PartiallySuccessful mixed file, and the copy of the first.
    assert.deepEqual(
        second.lines.filter((l) => l.message === "File already ingested; skipped").map((l) => l.fileName),
        ["transactions_20260930.csv", "transactions_20261001.csv", "transactions_20261003.csv", "transactions_20261004.csv", "transactions_20261005.csv"],
    );
    // Processed again: only the wrong-header file (a Failed batch saved nothing, so it is tried again).
    assert.deepEqual(await counts(), { batches: 6, transactions: 7, audits: 6 }, "one new batch; no new transactions");
    const mixed = (await batches()).filter((b) => b.source_file === key("transactions_20261001.csv"));
    assert.deepEqual(mixed.map((b) => b.status), ["PartiallySuccessful"], "the mixed file was not read again, so it did not come back as an all-rejected Failed batch");
    const headerFile = (await batches()).filter((b) => b.source_file === key("transactions_20261002.csv"));
    assert.deepEqual(headerFile.map((b) => b.status), ["Failed", "Failed"]);
    assert.deepEqual(await listKeys(s3), FIRST_RUN_FILES.map(key).sort(), "the same five objects");

    // And a third run again changes only the Failed file.
    await lambdaRun().run();
    assert.deepEqual(await counts(), { batches: 7, transactions: 7, audits: 7 });
    assert.equal((await batches()).filter((b) => b.source_file === key("transactions_20260930.csv")).length, 1);
    assert.equal((await batches()).filter((b) => b.source_file === key("transactions_20261001.csv")).length, 1);
});

test("an S3 failure: a Failed batch with the checksum and no source_file, nothing parsed or saved, and the run stops", { timeout: 120000 }, async () => {
    restoreS3Env();
    restoreS3Env = useLocalS3Env({ RAW_BUCKET: "crm-no-such-bucket-here" });
    const { run, lines } = lambdaRun();
    await assert.doesNotReject(run());

    assert.deepEqual(await counts(), { batches: 1, transactions: 0, audits: 1 }, "one Failed batch (the first file), the run stopped");
    const [batch] = await batches();
    assert.deepEqual([batch.status, batch.source_file, batch.error_message], ["Failed", null, "The raw file could not be uploaded to S3"]);
    assert.equal(batch.checksum, sha256(fixture("transactions_20260930.csv")), "the first file's checksum is known");
    assert.deepEqual([batch.records_processed, batch.records_accepted, batch.records_rejected], [0, 0, 0]);
    assert.deepEqual(await listKeys(s3), []);

    const stopped = lines.find((l) => l.message === "Run stopped after a system failure; later files were not processed");
    assert.equal(stopped.notProcessedCount, 5, "the other files were left for the next run");
    assert.doesNotMatch(JSON.stringify(lines), /crm-no-such-bucket-here/);
});

test("a failure after the upload keeps the S3 key in the Failed batch, and later files are left alone", { timeout: 120000 }, async () => {
    let lookups = 0;
    const known = { "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": { clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", accountStatus: "Active" } };
    const { run } = lambdaRun({
        lookupAccounts: async () => {
            lookups += 1;
            if (lookups === 2) throw new AccountLookupError("unavailable", "The account lookup request failed"); // the mixed file's lookup
            return known;
        },
    });
    await assert.doesNotReject(run());

    const rows = await batches();
    assert.deepEqual(rows.map((b) => [b.source_file, b.status]), [
        [key("transactions_20260930.csv"), "Successful"],
        [key("transactions_20261001.csv"), "Failed"],
    ]);
    assert.equal(rows[1].error_message, "The account lookup request failed");
    assert.equal(rows[1].checksum, sha256(fixture("transactions_20261001.csv")));
    assert.deepEqual(await counts(), { batches: 2, transactions: 3, audits: 2 }, "only the first file's transactions exist");
    assert.deepEqual(await listKeys(s3), [key("transactions_20260930.csv"), key("transactions_20261001.csv")].sort(), "the failing file's raw copy is there for replay; later files were not touched");
});

test("unsupported file names (not the .tmp file or the archive folder) are each recorded once as a Failed batch, never downloaded, and not recorded again", { timeout: 180000 }, async () => {
    const unsupported = async () =>
        (await query(`SELECT * FROM transactions.ingestion_batch WHERE error_message LIKE 'Unsupported file name or format:%' ORDER BY error_message`)).rows;

    const first = lambdaRun();
    await first.run();
    const rows = await unsupported();
    // The fixture folder holds three of them: README.txt, a wrong-case name and an impossible date. The .tmp file
    // (still being written) and the archive folder are not reported.
    assert.deepEqual(rows.map((b) => b.error_message), [
        'Unsupported file name or format: "README.txt". Expected transactions_YYYYMMDD.csv',
        'Unsupported file name or format: "Transactions_20261007.csv". Expected transactions_YYYYMMDD.csv',
        'Unsupported file name or format: "transactions_20261340.csv". Expected transactions_YYYYMMDD.csv',
    ]);
    assert.ok(rows.every((b) => b.status === "Failed" && b.source_file === null && b.checksum === null));
    assert.ok(rows.every((b) => [b.records_processed, b.records_accepted, b.records_rejected].every((n) => n === 0)));
    assert.equal((await listKeys(s3)).some((k) => /README|Transactions_20261007|20261340|\.tmp/.test(k)), false, "nothing was uploaded for them");

    // Each has its own audit entry, carrying the reason.
    const audited = (await query("SELECT after_value FROM transactions.audit_log WHERE after_value LIKE '%Unsupported file name or format:%'")).rows;
    assert.equal(audited.length, 3);

    // Running again finds the same three files and records nothing new.
    await lambdaRun().run();
    assert.equal((await unsupported()).length, 3);
});
