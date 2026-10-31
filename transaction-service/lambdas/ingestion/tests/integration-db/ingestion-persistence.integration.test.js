"use strict";
/**
 * Integration test of saving a file's outcome against a REAL PostgreSQL, with the real migrations:
 * the accepted transactions, the ingestion_batch summary and the audit entry commit together or not at all.
 *
 * The server is a throwaway PostgreSQL 16 container started and removed by this test (see isolated-postgres.js): its own
 * port on 127.0.0.1 and in-memory data. It never connects to, or changes, any PostgreSQL that is already running, such
 * as one on port 5432. Needs Docker running.
 *
 *   npm run test:integration:db --workspace @crm/ingestion
 *
 * THE audit_log TABLE BELOW IS A TEST-ONLY STAND-IN. The real table is created by the database team's
 * infrastructure/sql/setup-schemas.sql, which is not in the repository yet. Its columns come from what
 * @crm/shared/audit writes; the column types and the date_time default are assumptions. It is created
 * here, in the throwaway database only, and is not a migration.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resetConfigForTests } = require("@crm/shared/config");
const { query, closePool } = require("@crm/shared/db");
const { saveIngestionBatch, buildBatchSummary, buildFailedSummary, findIngestedBatch } = require("../../src/db/ingestion-batch");
const { createProcessMessage } = require("../../src/ingest");
const { createAccountLookup } = require("../../src/accounts");
const { AccountLookupError, StorageError } = require("../../src/errors");
const { buildRawKey } = require("../../src/storage/s3");
const { startIsolatedPostgres, containerExists } = require("./isolated-postgres");

const MIGRATIONS = path.resolve(__dirname, "../../../../migrations");
const ACCOUNTS_FIXTURE = path.join(__dirname, "..", "fixtures", "accounts.json");

const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHECKSUM = "c".repeat(64);
const START = new Date("2026-10-06T12:00:00Z");
const END = new Date("2026-10-06T12:00:05Z");
const NOW = new Date("2026-10-06T12:00:00Z");
const id = (n) => `abcdef00-0000-4000-8000-${String(n).padStart(12, "0")}`;

const record = (n, overrides = {}) => ({
    transactionId: id(n),
    clientId: CLIENT,
    accountId: ACCOUNT,
    transactionType: "Deposit",
    amount: "250.00",
    date: "2026-10-04T08:30:00.000Z",
    status: "Completed",
    rowNumber: n,
    ...overrides,
});
const rejection = (row, transactionId = null) => ({ row, transactionId, reasons: ["amount: must be greater than zero"] });
const outcome = (accepted, rejected, fileError = null) => ({ fileError, accepted, rejected });

const ENV_NAMES = ["DB_HOST", "DB_PORT", "DB_NAME", "DB_SCHEMA", "DB_SECRET_ARN", "DB_SECRET_JSON", "DB_POOL_MAX", "DB_SSL"];
let server;
let savedEnv;

async function counts() {
    const one = async (table) => (await query(`SELECT count(*)::int AS n FROM transactions.${table}`)).rows[0].n;
    return { batches: await one("ingestion_batch"), transactions: await one("transaction"), audits: await one("audit_log") };
}
const EMPTY = { batches: 0, transactions: 0, audits: 0 };

/** A transaction saved by an earlier run: it needs its earlier batch too (batch_id is NOT NULL). */
async function insertExistingTransaction(transactionId) {
    const { rows } = await query(
        `INSERT INTO transactions.ingestion_batch (start_time, end_time, status, triggered_by)
         VALUES ('2026-10-01T07:00:00Z', '2026-10-01T07:00:01Z', 'Successful', 'EventDriven') RETURNING batch_id`,
    );
    await query(
        `INSERT INTO transactions.transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
         VALUES ($1, $2, $3, 'Deposit', 1.00, '2026-10-01T08:00:00Z', 'Completed', $4)`,
        [transactionId, CLIENT, ACCOUNT, rows[0].batch_id],
    );
}

const save = (overrides = {}, deps) =>
    saveIngestionBatch(
        {
            summary: buildBatchSummary(outcome([record(1), record(2)], [])),
            records: [record(1), record(2)],
            checksum: CHECKSUM,
            triggeredBy: "EventDriven",
            requestedBy: null,
            startTime: START,
            endTime: END,
            ...overrides,
        },
        deps,
    );

test.before(async () => {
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
        DB_POOL_MAX: "1", // as in the Lambda: this is what makes a pooled query() inside a transaction a deadlock
    });
    delete process.env.DB_SSL;
    resetConfigForTests();

    await query("CREATE SCHEMA transactions");
    for (const file of fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
        await query(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
    }
    // TEST-ONLY STAND-IN for the database team's audit_log (see the header of this file).
    await query(`
        CREATE TABLE transactions.audit_log (
            log_id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
            crud_action    text        NOT NULL,
            entity_id      text        NOT NULL,
            attribute_name text,
            before_value   text,
            after_value    text,
            agent_id       text        NOT NULL,
            date_time      timestamptz NOT NULL DEFAULT now()
        )`);
});

test.beforeEach(async () => {
    await query("TRUNCATE transactions.transaction, transactions.ingestion_batch, transactions.audit_log");
});

test.after(async () => {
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
// The three outcomes
// ---------------------------------------------------------------------------------------------

test("a Successful file commits its transactions, its batch and its audit entry together", { timeout: 30000 }, async () => {
    const saved = await save({
        summary: buildBatchSummary(outcome([record(1, { amount: "0.10" }), record(2, { amount: "1234567890123.45" })], [])),
        records: [record(1, { amount: "0.10" }), record(2, { amount: "1234567890123.45" })],
    });
    assert.equal(saved.status, "Successful");

    const batch = (await query("SELECT * FROM transactions.ingestion_batch")).rows[0];
    assert.equal(batch.batch_id, saved.batchId);
    assert.deepEqual(
        [batch.status, batch.records_processed, batch.records_accepted, batch.records_rejected, batch.error_message],
        ["Successful", 2, 2, 0, null],
    );
    assert.deepEqual([batch.source_file, batch.checksum, batch.triggered_by], [null, CHECKSUM, "EventDriven"]);
    assert.deepEqual([batch.start_time.toISOString(), batch.end_time.toISOString()], [START.toISOString(), END.toISOString()]);
    assert.deepEqual(batch.rejection_details, []);

    const rows = (await query("SELECT *, amount::text AS amount_text FROM transactions.transaction ORDER BY transaction_id")).rows;
    assert.deepEqual(rows.map((r) => r.transaction_id), [id(1), id(2)]);
    assert.ok(rows.every((r) => r.batch_id === saved.batchId), "each transaction points at its batch");
    assert.deepEqual(rows.map((r) => r.amount_text), ["0.10", "1234567890123.45"], "decimals are stored exactly");
    assert.equal(rows[0].date.toISOString(), "2026-10-04T08:30:00.000Z");

    const audit = (await query("SELECT * FROM transactions.audit_log")).rows;
    assert.equal(audit.length, 1);
    assert.deepEqual([audit[0].crud_action, audit[0].entity_id, audit[0].agent_id], ["Create", saved.batchId, "system:ingestion"]);
    assert.deepEqual(JSON.parse(audit[0].after_value), {
        sourceFile: null,
        status: "Successful",
        recordsProcessed: 2,
        recordsAccepted: 2,
        recordsRejected: 0,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        errorMessage: null,
        rejections: [],
        rejectionsTruncated: false,
    });
});

test("a PartiallySuccessful file stores its accepted rows and its rejection details, and audits the requester", { timeout: 30000 }, async () => {
    const rejected = [rejection(2, id(9)), rejection(3)];
    const saved = await save({
        summary: buildBatchSummary(outcome([record(1)], rejected)),
        records: [record(1)],
        triggeredBy: "Admin",
        requestedBy: "admin-user-1",
    });
    assert.equal(saved.status, "PartiallySuccessful");

    const batch = (await query("SELECT * FROM transactions.ingestion_batch")).rows[0];
    assert.deepEqual([batch.records_processed, batch.records_accepted, batch.records_rejected, batch.triggered_by], [3, 1, 2, "Admin"]);
    assert.deepEqual(batch.rejection_details, rejected);
    assert.deepEqual(await counts(), { batches: 1, transactions: 1, audits: 1 });
    assert.equal((await query("SELECT agent_id FROM transactions.audit_log")).rows[0].agent_id, "admin-user-1");
});

test("a Failed file with every row rejected stores the reasons, no error_message and no transactions", { timeout: 30000 }, async () => {
    const rejected = [rejection(1, id(1)), rejection(2, id(2))];
    const saved = await save({ summary: buildBatchSummary(outcome([], rejected)), records: [] });
    assert.equal(saved.status, "Failed");

    const batch = (await query("SELECT * FROM transactions.ingestion_batch")).rows[0];
    assert.deepEqual([batch.status, batch.records_processed, batch.records_accepted, batch.records_rejected], ["Failed", 2, 0, 2]);
    assert.equal(batch.error_message, null);
    assert.deepEqual(batch.rejection_details, rejected);
    assert.deepEqual(await counts(), { batches: 1, transactions: 0, audits: 1 }, "audited like any other batch");
    assert.equal(JSON.parse((await query("SELECT after_value FROM transactions.audit_log")).rows[0].after_value).status, "Failed");
});

test("every transaction field is stored and nothing extra: rowNumber has no column to go to", { timeout: 30000 }, async () => {
    await save({ records: [record(1), record(2)] }); // the records carry rowNumber; the save must still succeed
    const columns = (
        await query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'transactions' AND table_name = 'transaction' ORDER BY ordinal_position")
    ).rows.map((r) => r.column_name);
    assert.ok(!columns.includes("row_number") && !columns.includes("rownumber"));
    assert.deepEqual(columns, [
        "transaction_id", "client_id", "account_id", "transaction_type", "amount", "date", "status", "batch_id", "created_at", "updated_at",
    ]);
    const row = (await query("SELECT * FROM transactions.transaction WHERE transaction_id = $1", [id(1)])).rows[0];
    assert.deepEqual(
        [row.client_id, row.account_id, row.transaction_type, row.status],
        [CLIENT, ACCOUNT, "Deposit", "Completed"],
    );
});

// ---------------------------------------------------------------------------------------------
// Atomicity: all or nothing
// ---------------------------------------------------------------------------------------------

test("a failure part-way rolls back everything: no batch, no transactions, no audit entry", { timeout: 30000 }, async () => {
    await insertExistingTransaction(id(2)); // the second record will collide with this one
    const before = await counts();
    assert.deepEqual(before, { batches: 1, transactions: 1, audits: 0 }, "only the earlier run's batch and transaction");

    await assert.rejects(save({ records: [record(1), record(2), record(3)] }), (err) => err.code === "23505");

    assert.deepEqual(await counts(), before, "not even the batch row, nor the records that did not collide, survived");
    assert.equal((await query("SELECT count(*)::int AS n FROM transactions.transaction WHERE transaction_id = $1", [id(1)])).rows[0].n, 0);
});

test("if the audit entry cannot be written, the batch and the transactions are rolled back too", { timeout: 30000 }, async () => {
    const failure = new Error("audit_log is not writable");
    await assert.rejects(
        save({}, { writeAudit: async () => { throw failure; } }),
        (err) => err === failure,
    );
    assert.deepEqual(await counts(), EMPTY);
});

test("after a rolled-back save, a separate Failed batch with its own audit entry is recorded", { timeout: 30000 }, async () => {
    await insertExistingTransaction(id(1));
    await assert.rejects(save(), (err) => err.code === "23505");
    assert.deepEqual(await counts(), { batches: 1, transactions: 1, audits: 0 }, "the earlier run's batch only");

    // What ingest.js does next: a fresh transaction, no transactions, a fixed message.
    const recorded = await saveIngestionBatch({
        summary: buildFailedSummary("The transactions could not be saved because of a system error"),
        checksum: CHECKSUM,
        triggeredBy: "EventDriven",
        startTime: START,
        endTime: END,
    });
    assert.equal(recorded.status, "Failed");
    assert.deepEqual(await counts(), { batches: 2, transactions: 1, audits: 1 }, "one new Failed batch and its audit entry; still only the pre-existing transaction");

    const batch = (await query("SELECT * FROM transactions.ingestion_batch WHERE status = 'Failed'")).rows[0];
    assert.deepEqual([batch.status, batch.records_processed, batch.error_message], ["Failed", 0, "The transactions could not be saved because of a system error"]);
    assert.doesNotMatch(JSON.stringify(batch), /duplicate key|transaction_pkey|Key \(/, "no database error text was stored");
});

// ---------------------------------------------------------------------------------------------
// Has this checksum already been ingested successfully?
// ---------------------------------------------------------------------------------------------

test("a checksum is found when a Successful or PartiallySuccessful batch holds it, and not when only a Failed one does", { timeout: 30000 }, async () => {
    const sums = { successful: "1".repeat(64), partial: "2".repeat(64), allRejected: "3".repeat(64), systemFailure: "4".repeat(64), unseen: "5".repeat(64) };
    const ok = await save({ checksum: sums.successful });
    await save({
        summary: buildBatchSummary(outcome([record(11)], [rejection(2)])),
        records: [record(11)],
        checksum: sums.partial,
    });
    await save({ summary: buildBatchSummary(outcome([], [rejection(1)])), records: [], checksum: sums.allRejected });
    await saveIngestionBatch({
        summary: buildFailedSummary("The transactions could not be saved because of a system error"),
        checksum: sums.systemFailure,
        triggeredBy: "EventDriven",
        startTime: START,
        endTime: END,
    });

    const partialBatch = (await query("SELECT batch_id FROM transactions.ingestion_batch WHERE checksum = $1", [sums.partial])).rows[0].batch_id;
    assert.deepEqual(await findIngestedBatch(sums.successful), { batchId: ok.batchId });
    assert.deepEqual(await findIngestedBatch(sums.partial), { batchId: partialBatch }, "PartiallySuccessful qualifies too");
    assert.equal(await findIngestedBatch(sums.allRejected), null, "a Failed batch (every row rejected) does not qualify");
    assert.equal(await findIngestedBatch(sums.systemFailure), null, "a Failed batch (system failure) does not qualify");
    assert.equal(await findIngestedBatch(sums.unseen), null);
    // Asking again changes nothing: it is a read.
    assert.deepEqual(await findIngestedBatch(sums.successful), { batchId: ok.batchId });
    assert.deepEqual(await counts(), { batches: 4, transactions: 3, audits: 4 });
});

test("a batch saved without a checksum never matches, and a later Successful batch for the same file does", { timeout: 30000 }, async () => {
    await saveIngestionBatch({
        summary: buildFailedSummary("Could not connect to the SFTP server"),
        triggeredBy: "EventDriven",
        startTime: START,
        endTime: END,
    });
    assert.equal(await findIngestedBatch(CHECKSUM), null);

    await save({ checksum: CHECKSUM, records: [record(21)], summary: buildBatchSummary(outcome([record(21)], [])) });
    assert.notEqual(await findIngestedBatch(CHECKSUM), null);
});

// ---------------------------------------------------------------------------------------------
// A whole run: real database, real checks, fake SFTP
// ---------------------------------------------------------------------------------------------

const HEADER = "transactionId,clientId,accountId,transactionType,amount,date,status";
const csvRow = (n, date, overrides = {}) =>
    [id(n), CLIENT, ACCOUNT, "Deposit", "10.00", date, "Completed"].map((v, i) => overrides[i] ?? v).join(",");
const csv = (...rows) => Buffer.from(`${HEADER}\n${rows.join("\n")}\n`);
const file = (date) => ({ name: `transactions_${date.replaceAll("-", "")}.csv`, fileDate: date });

function fakeSftp(files) {
    const events = [];
    return {
        events,
        sftp: {
            async listFiles() { return files.map((x) => x.file); },
            async listUnsupportedFiles() { return []; },
            async download(f) { events.push(`download ${f.name}`); return files.find((x) => x.file.name === f.name).content; },
            async close() {},
        },
    };
}

// The database, the checksum query, the duplicate query and the saving are all real here. SFTP and S3 are in-memory:
// `uploads` records what would be stored (the MinIO / SFTP container versions are in tests/integration-e2e).
function run(files, { lookupAccounts, rawStore, uploads = [] } = {}) {
    const { sftp, events } = fakeSftp(files);
    const quiet = { info() {}, warn() {}, error() {}, debug() {} };
    const lookup = lookupAccounts || createAccountLookup({ mode: "stub", logger: quiet, stub: { fixturePath: ACCOUNTS_FIXTURE } });
    const processMessage = createProcessMessage({
        getCredentials: async () => ({}),
        connect: async () => sftp,
        lookupAccounts: lookup,
        rawStore: rawStore || {
            async putRawFile({ fileName, content }) {
                uploads.push({ fileName, content });
                return { key: buildRawKey(fileName) };
            },
        },
        now: () => NOW,
        logger: quiet,
    });
    return { run: () => processMessage({ triggeredBy: "EventDriven", requestedBy: null, requestId: "r" }), events, uploads };
}

test("a run saves each file's outcome: a valid file, a wrong header, and a file with an already-ingested id", { timeout: 60000 }, async () => {
    const { run: go } = run([
        { file: file("2026-10-02"), content: csv(csvRow(1, "2026-10-02T08:00:00Z"), csvRow(2, "2026-10-02T09:00:00Z")) },
        { file: file("2026-10-03"), content: Buffer.from("transactionId,clientId\nx,y\n") },
        { file: file("2026-10-04"), content: csv(csvRow(3, "2026-10-04T08:00:00Z"), csvRow(1, "2026-10-04T09:00:00Z")) }, // id(1) was ingested from the first file
    ]);
    await go();

    const batches = (await query("SELECT * FROM transactions.ingestion_batch ORDER BY created_at, status DESC")).rows;
    const byStatus = Object.fromEntries(batches.map((b) => [b.status, b]));
    assert.deepEqual(batches.map((b) => b.status).sort(), ["Failed", "PartiallySuccessful", "Successful"]);
    assert.deepEqual([byStatus.Successful.records_accepted, byStatus.Successful.records_rejected], [2, 0]);
    assert.match(byStatus.Failed.error_message, /^The header must contain exactly these columns/);
    assert.deepEqual([byStatus.PartiallySuccessful.records_accepted, byStatus.PartiallySuccessful.records_rejected], [1, 1]);
    assert.deepEqual(byStatus.PartiallySuccessful.rejection_details, [
        { row: 2, transactionId: id(1), accountId: ACCOUNT, reasons: ["transactionId: already exists"] },
    ]);
    assert.deepEqual(
        (await query("SELECT source_file FROM transactions.ingestion_batch ORDER BY source_file")).rows.map((r) => r.source_file),
        [
            "raw/transactions/2026/10/02/transactions_20261002.csv",
            "raw/transactions/2026/10/03/transactions_20261003.csv",
            "raw/transactions/2026/10/04/transactions_20261004.csv",
        ],
        "every batch points at its raw file, whatever its outcome",
    );

    const transactions = (await query("SELECT transaction_id FROM transactions.transaction ORDER BY transaction_id")).rows.map((r) => r.transaction_id);
    assert.deepEqual(transactions, [id(1), id(2), id(3)], "three transactions: id(1) was not inserted a second time");
    assert.equal((await counts()).audits, 3, "one audit entry per batch, Failed included");
    const audited = (await query("SELECT entity_id FROM transactions.audit_log")).rows.map((r) => r.entity_id).sort();
    assert.deepEqual(audited, batches.map((b) => b.batch_id).sort());
});

test("a system failure part-way through a run: earlier files stay saved, the failing one is recorded Failed, later ones are left alone", { timeout: 60000 }, async () => {
    let lookups = 0;
    const known = { [ACCOUNT]: { clientId: CLIENT, accountStatus: "Active" } };
    const { run: go, events } = run(
        [
            { file: file("2026-10-02"), content: csv(csvRow(1, "2026-10-02T08:00:00Z")) },
            { file: file("2026-10-03"), content: csv(csvRow(2, "2026-10-03T08:00:00Z")) },
            { file: file("2026-10-04"), content: csv(csvRow(3, "2026-10-04T08:00:00Z")) },
        ],
        {
            lookupAccounts: async () => {
                lookups += 1;
                if (lookups === 2) throw new AccountLookupError("unavailable", "The account lookup request failed");
                return known;
            },
        },
    );
    await assert.doesNotReject(go(), "the failure was recorded, so the run ends normally");

    const batches = (await query("SELECT status, error_message, checksum, records_processed FROM transactions.ingestion_batch ORDER BY created_at, status DESC")).rows;
    assert.deepEqual(batches.map((b) => b.status).sort(), ["Failed", "Successful"]);
    const failed = batches.find((b) => b.status === "Failed");
    assert.equal(failed.error_message, "The account lookup request failed");
    assert.match(failed.checksum, /^[0-9a-f]{64}$/);
    assert.equal(failed.records_processed, 0);
    assert.deepEqual(
        (await query("SELECT transaction_id FROM transactions.transaction")).rows.map((r) => r.transaction_id),
        [id(1)],
        "only the first file's transaction was stored",
    );
    assert.equal((await counts()).audits, 2);
    assert.ok(!events.includes("download transactions_20261004.csv"), "the third file was not touched");
});

// ---------------------------------------------------------------------------------------------
// Skipping what was already ingested, with the real checksum query on the real table
// ---------------------------------------------------------------------------------------------

test("running the same files again: Successful and PartiallySuccessful files are skipped; only the Failed one is processed again", { timeout: 60000 }, async () => {
    const files = [
        { file: file("2026-10-02"), content: csv(csvRow(1, "2026-10-02T08:00:00Z"), csvRow(2, "2026-10-02T09:00:00Z")) }, // -> Successful
        { file: file("2026-10-03"), content: Buffer.from("transactionId,clientId\nx,y\n") }, //                            -> Failed (wrong header)
        { file: file("2026-10-04"), content: csv(csvRow(3, "2026-10-04T08:00:00Z"), csvRow(4, "2026-10-04T09:00:00Z", { 3: "oops" })) }, // -> PartiallySuccessful
    ];
    const first = run(files);
    await first.run();
    assert.deepEqual(
        (await query("SELECT status FROM transactions.ingestion_batch ORDER BY status")).rows.map((r) => r.status),
        ["Failed", "PartiallySuccessful", "Successful"],
    );
    assert.equal(first.uploads.length, 3);
    assert.deepEqual(await counts(), { batches: 3, transactions: 3, audits: 3 });

    const second = run(files);
    await second.run();
    // The Successful and the PartiallySuccessful files are skipped: no upload, no batch, no audit entry.
    assert.deepEqual(second.uploads.map((u) => u.fileName), ["transactions_20261003.csv"], "only the Failed file is read again");
    assert.deepEqual(await counts(), { batches: 4, transactions: 3, audits: 4 }, "one new batch (the Failed file again); no new transactions");

    // The PartiallySuccessful file still has exactly its original batch: it did not come back as an all-rejected Failed batch.
    const forPartial = (await query("SELECT status, records_accepted, records_rejected FROM transactions.ingestion_batch WHERE source_file LIKE '%20261004%'")).rows;
    assert.deepEqual(forPartial.map((b) => [b.status, b.records_accepted, b.records_rejected]), [["PartiallySuccessful", 1, 1]]);

    // A third run changes only the Failed file again.
    const third = run(files);
    await third.run();
    assert.deepEqual(third.uploads.map((u) => u.fileName), ["transactions_20261003.csv"]);
    assert.equal((await query("SELECT count(*)::int AS n FROM transactions.ingestion_batch WHERE source_file LIKE '%20261002%'")).rows[0].n, 1);
    assert.equal((await query("SELECT count(*)::int AS n FROM transactions.ingestion_batch WHERE source_file LIKE '%20261003%'")).rows[0].n, 3, "the Failed file: once per run");
});

test("a copy of an ingested file under another name is skipped in the same run", { timeout: 60000 }, async () => {
    const content = csv(csvRow(1, "2026-10-02T08:00:00Z"));
    const { run: go, uploads } = run([
        { file: file("2026-10-02"), content },
        { file: file("2026-10-03"), content }, // identical bytes
    ]);
    await go();
    assert.deepEqual(uploads.map((u) => u.fileName), ["transactions_20261002.csv"]);
    assert.deepEqual(await counts(), { batches: 1, transactions: 1, audits: 1 });
});

test("an S3 failure leaves a Failed batch with the checksum and no source_file, and no transactions", { timeout: 60000 }, async () => {
    const content = csv(csvRow(1, "2026-10-02T08:00:00Z"));
    const { run: go, events } = run(
        [
            { file: file("2026-10-02"), content },
            { file: file("2026-10-03"), content: csv(csvRow(2, "2026-10-03T08:00:00Z")) },
        ],
        { rawStore: { putRawFile: async () => { throw new StorageError("upload", "The raw file could not be uploaded to S3"); } } },
    );
    await assert.doesNotReject(go());

    assert.deepEqual(await counts(), { batches: 1, transactions: 0, audits: 1 }, "one Failed batch, nothing parsed or saved");
    const batch = (await query("SELECT * FROM transactions.ingestion_batch")).rows[0];
    assert.deepEqual([batch.status, batch.source_file, batch.error_message], ["Failed", null, "The raw file could not be uploaded to S3"]);
    assert.match(batch.checksum, /^[0-9a-f]{64}$/);
    assert.ok(!events.includes("download transactions_20261003.csv"), "the run stopped");
});
