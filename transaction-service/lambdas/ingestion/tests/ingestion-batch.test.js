"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    buildBatchSummary,
    buildFailedSummary,
    safeFailureMessage,
    saveIngestionBatch,
    findIngestedBatch,
    buildUnsupportedFileSummary,
    safeFileName,
    findFailedBatchByMessage,
    databaseFailureMessage,
    SKIP_STATUSES,
    SYSTEM_AGENT,
} = require("../src/db/ingestion-batch");
const { SftpError, InvalidFileError, AccountLookupError, StorageError } = require("../src/errors");

const BATCH_ID = "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c";
const START = new Date("2026-10-06T12:00:00Z");
const END = new Date("2026-10-06T12:00:05Z");
const CHECKSUM = "a".repeat(64);

const record = (n, overrides = {}) => ({
    transactionId: `abcdef00-0000-4000-8000-${String(n).padStart(12, "0")}`,
    clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    transactionType: "Deposit",
    amount: "250.00",
    date: "2026-10-04T08:30:00.000Z",
    status: "Completed",
    rowNumber: n,
    ...overrides,
});
const rejection = (row) => ({ row, transactionId: null, reasons: ["amount: must be greater than zero"] });
const result = (accepted, rejected, fileError = null) => ({ fileError, accepted, rejected });

// ---------------------------------------------------------------------------------------------
// Batch status and counts
// ---------------------------------------------------------------------------------------------

test("no rejected rows is Successful", () => {
    const summary = buildBatchSummary(result([record(1), record(2)], []));
    assert.equal(summary.status, "Successful");
    assert.deepEqual([summary.recordsProcessed, summary.recordsAccepted, summary.recordsRejected], [2, 2, 0]);
    assert.deepEqual(summary.rejectionDetails, []);
    assert.equal(summary.errorMessage, null);
});

test("a file with no records at all (header only) is Successful with zero counts", () => {
    const summary = buildBatchSummary(result([], []));
    assert.equal(summary.status, "Successful");
    assert.deepEqual([summary.recordsProcessed, summary.recordsAccepted, summary.recordsRejected], [0, 0, 0]);
});

test("some accepted and some rejected is PartiallySuccessful, and keeps the rejection details", () => {
    const rejected = [rejection(2), rejection(3)];
    const summary = buildBatchSummary(result([record(1)], rejected));
    assert.equal(summary.status, "PartiallySuccessful");
    assert.deepEqual([summary.recordsProcessed, summary.recordsAccepted, summary.recordsRejected], [3, 1, 2]);
    assert.deepEqual(summary.rejectionDetails, rejected);
    assert.equal(summary.errorMessage, null);
});

test("every record rejected is Failed, with the reasons in rejection_details and no error_message", () => {
    const rejected = [rejection(1), rejection(2)];
    const summary = buildBatchSummary(result([], rejected));
    assert.equal(summary.status, "Failed");
    assert.deepEqual([summary.recordsProcessed, summary.recordsAccepted, summary.recordsRejected], [2, 0, 2]);
    assert.deepEqual(summary.rejectionDetails, rejected);
    assert.equal(summary.errorMessage, null);
});

test("an unreadable file or wrong header is Failed with zero counts and the file error's fixed message", () => {
    const fileError = new InvalidFileError("header", "The header must contain exactly these columns: a, b");
    const summary = buildBatchSummary(result([], [], fileError));
    assert.equal(summary.status, "Failed");
    assert.deepEqual([summary.recordsProcessed, summary.recordsAccepted, summary.recordsRejected], [0, 0, 0]);
    assert.deepEqual(summary.rejectionDetails, []);
    assert.equal(summary.errorMessage, "The header must contain exactly these columns: a, b");
});

test("accepted + rejected always equals processed, which the database requires", () => {
    for (const [accepted, rejected] of [[0, 0], [3, 0], [0, 4], [2, 5]]) {
        const s = buildBatchSummary(
            result(Array.from({ length: accepted }, (_, i) => record(i + 1)), Array.from({ length: rejected }, (_, i) => rejection(i + 1))),
        );
        assert.equal(s.recordsAccepted + s.recordsRejected, s.recordsProcessed);
    }
});

test("a system-failure summary is Failed, empty, and carries only the message it is given", () => {
    assert.deepEqual(buildFailedSummary("The account lookup request failed"), {
        status: "Failed",
        recordsProcessed: 0,
        recordsAccepted: 0,
        recordsRejected: 0,
        rejectionDetails: [],
        errorMessage: "The account lookup request failed",
    });
});

// ---------------------------------------------------------------------------------------------
// Safe error messages
// ---------------------------------------------------------------------------------------------

test("our own errors keep their fixed wording as the stored message", () => {
    assert.equal(safeFailureMessage(new SftpError("connect", "Could not connect to the SFTP server")), "Could not connect to the SFTP server");
    assert.equal(safeFailureMessage(new AccountLookupError("unavailable", "The account lookup request failed")), "The account lookup request failed");
    assert.equal(safeFailureMessage(new InvalidFileError("empty", "The file is empty")), "The file is empty");
    assert.equal(safeFailureMessage(new StorageError("config", "The raw file bucket is not configured")), "The raw file bucket is not configured");
    assert.equal(safeFailureMessage(new StorageError("upload", "The raw file could not be uploaded to S3", new Error("SECRET"))), "The raw file could not be uploaded to S3");
});

test("any other error is replaced by the fallback, so its own text is never stored", () => {
    const leaky = Object.assign(new Error('duplicate key value violates "transaction_pkey" Key (transaction_id)=(SECRET) already exists'), { code: "23505" });
    assert.equal(safeFailureMessage(leaky, "The transactions could not be saved because of a system error"), "The transactions could not be saved because of a system error");
    assert.equal(safeFailureMessage(new TypeError("SECRET-TEXT")), "An unexpected error occurred while processing the file");
    assert.equal(safeFailureMessage(undefined), "An unexpected error occurred while processing the file");
    assert.equal(safeFailureMessage("a thrown string SECRET"), "An unexpected error occurred while processing the file");
});

test("an error of ours with an empty message falls back too", () => {
    assert.equal(safeFailureMessage(new SftpError("connect", ""), "fallback text"), "fallback text");
});

// ---------------------------------------------------------------------------------------------
// Saving: one transaction, in order, nothing but Transaction fields
// ---------------------------------------------------------------------------------------------

/** A fake database that behaves like withTransaction: commit when fn returns, roll back when it throws. */
function fakeDatabase({ failWhen } = {}) {
    const state = { statements: [], audits: [], committed: false, rolledBack: false, auditTx: null };
    const tx = {
        async query(sql, params) {
            state.statements.push({ sql, params });
            if (failWhen && failWhen(sql)) throw Object.assign(new Error("insert failed: Key (transaction_id)=(SECRET)"), { code: "23505" });
            return /INSERT INTO ingestion_batch/.test(sql) ? { rows: [{ batch_id: BATCH_ID }] } : { rows: [] };
        },
    };
    const withTransaction = async (fn) => {
        try {
            const value = await fn(tx);
            state.committed = true;
            return value;
        } catch (err) {
            state.rolledBack = true;
            throw err;
        }
    };
    const writeAudit = async (givenTx, entry) => {
        state.auditTx = givenTx;
        state.audits.push(entry);
    };
    return { state, tx, deps: { withTransaction, writeAudit } };
}

const save = (db, overrides = {}) =>
    saveIngestionBatch(
        {
            summary: buildBatchSummary(result([record(1), record(2), record(3)], [rejection(4)])),
            records: [record(1), record(2), record(3)],
            checksum: CHECKSUM,
            triggeredBy: "EventDriven",
            requestedBy: null,
            startTime: START,
            endTime: END,
            ...overrides,
        },
        db.deps,
    );

test("saves the batch first, then the transactions, then the audit entry, in one transaction", async () => {
    const db = fakeDatabase();
    const saved = await save(db);

    assert.equal(db.state.statements.length, 2);
    assert.match(db.state.statements[0].sql, /INSERT INTO ingestion_batch/);
    assert.match(db.state.statements[1].sql, /INSERT INTO transaction\b/);
    assert.equal(db.state.audits.length, 1);
    assert.equal(db.state.auditTx, db.tx, "the audit entry is written on the SAME transaction client");
    assert.equal(db.state.committed, true);
    assert.deepEqual(saved, { batchId: BATCH_ID, status: "PartiallySuccessful" });
});

test("the batch row holds the summary, who and when, and the checksum", async () => {
    const db = fakeDatabase();
    await save(db, { triggeredBy: "Admin", requestedBy: "admin-1" });
    const [sourceFile, startTime, endTime, status, processed, accepted, rejected, details, errorMessage, triggeredBy, checksum] =
        db.state.statements[0].params;

    assert.deepEqual([sourceFile, startTime, endTime, status], [null, START, END, "PartiallySuccessful"]);
    assert.deepEqual([processed, accepted, rejected], [4, 3, 1]);
    assert.deepEqual(JSON.parse(details), [rejection(4)]);
    assert.deepEqual([errorMessage, triggeredBy, checksum], [null, "Admin", CHECKSUM]);
});

test("one statement saves all the transactions, with exactly the Transaction fields: never rowNumber", async () => {
    const db = fakeDatabase();
    await save(db);
    const { sql, params } = db.state.statements[1];

    assert.equal(db.state.statements.filter((s) => /INSERT INTO transaction\b/.test(s.sql)).length, 1, "one statement, however many records");
    assert.doesNotMatch(sql, /rowNumber|row_number/i);
    assert.equal(params.length, 8, "7 columns as parallel arrays, then the batch id");
    const columns = params.slice(0, 7);
    for (const values of columns) assert.equal(values.length, 3, "one value per record in every column");
    assert.deepEqual(columns[0], [record(1).transactionId, record(2).transactionId, record(3).transactionId]);
    assert.deepEqual(columns[4], ["250.00", "250.00", "250.00"], "amounts stay text, so the decimal is exact");
    assert.equal(params[7], BATCH_ID);
    assert.ok(!JSON.stringify(params).includes("rowNumber"));
});

test("with no accepted records there is no transaction insert, but the batch and its audit entry are still saved", async () => {
    const db = fakeDatabase();
    await save(db, { summary: buildBatchSummary(result([], [rejection(1)])), records: [] });
    assert.equal(db.state.statements.length, 1);
    assert.equal(db.state.audits.length, 1);
    assert.equal(db.state.committed, true);
});

test("the audit entry is a Create of the batch with the documented afterValue", async () => {
    const db = fakeDatabase();
    await save(db);
    assert.deepEqual(db.state.audits[0], {
        crudAction: "Create",
        entityId: BATCH_ID,
        afterValue: {
            sourceFile: null,
            status: "PartiallySuccessful",
            recordsProcessed: 4,
            recordsAccepted: 3,
            recordsRejected: 1,
            startTime: START.toISOString(),
            endTime: END.toISOString(),
            errorMessage: null,
            rejections: [rejection(4)],
            rejectionsTruncated: false,
        },
        agentId: SYSTEM_AGENT,
    });
    assert.equal(SYSTEM_AGENT, "system:ingestion");
});

test("the audit entry lists why records were rejected, and caps the list at 50 with a flag", async () => {
    const many = Array.from({ length: 60 }, (_, i) => rejection(i + 1));
    const db = fakeDatabase();
    await save(db, { summary: buildBatchSummary(result([record(1)], many)), records: [record(1)] });
    const { recordsRejected, rejections, rejectionsTruncated } = db.state.audits[0].afterValue;
    assert.equal(recordsRejected, 60, "the count stays exact");
    assert.deepEqual(rejections, many.slice(0, 50));
    assert.equal(rejectionsTruncated, true);
    assert.equal(JSON.parse(db.state.statements[0].params[7]).length, 60, "the batch row keeps every rejection");

    const few = fakeDatabase();
    await save(few, { summary: buildBatchSummary(result([record(1)], many.slice(0, 50))), records: [record(1)] });
    assert.equal(few.state.audits[0].afterValue.rejectionsTruncated, false, "exactly 50 is not truncated");
});

test("the audit actor is the requester when there is one, otherwise system:ingestion", async () => {
    const asAdmin = fakeDatabase();
    await save(asAdmin, { triggeredBy: "Admin", requestedBy: "admin-user-7" });
    assert.equal(asAdmin.state.audits[0].agentId, "admin-user-7");

    const scheduled = fakeDatabase();
    await save(scheduled, { requestedBy: null });
    assert.equal(scheduled.state.audits[0].agentId, "system:ingestion");
});

test("a Failed batch is saved the same way, and audited too", async () => {
    const db = fakeDatabase();
    const saved = await saveIngestionBatch(
        { summary: buildFailedSummary("The account lookup request failed"), triggeredBy: "EventDriven", startTime: START, endTime: END },
        db.deps,
    );
    assert.equal(saved.status, "Failed");
    assert.equal(db.state.statements.length, 1, "no transactions");
    const params = db.state.statements[0].params;
    assert.deepEqual([params[0], params[8], params[10]], [null, "The account lookup request failed", null], "no source file, the message, no checksum");
    assert.deepEqual(db.state.audits[0].afterValue, {
        sourceFile: null,
        status: "Failed",
        recordsProcessed: 0,
        recordsAccepted: 0,
        recordsRejected: 0,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        errorMessage: "The account lookup request failed",
        rejections: [],
        rejectionsTruncated: false,
    });
    assert.equal(db.state.committed, true);
});

test("if saving the transactions fails, nothing is audited and the error reaches the caller, rolled back", async () => {
    const db = fakeDatabase({ failWhen: (sql) => /INSERT INTO transaction\b/.test(sql) });
    await assert.rejects(save(db), (err) => err.code === "23505");
    assert.equal(db.state.audits.length, 0);
    assert.equal(db.state.rolledBack, true);
    assert.equal(db.state.committed, false);
});

test("if the audit entry fails, the whole save fails and rolls back", async () => {
    const db = fakeDatabase();
    const failure = new Error("audit_log is not writable");
    await assert.rejects(
        saveIngestionBatch(
            { summary: buildBatchSummary(result([record(1)], [])), records: [record(1)], triggeredBy: "EventDriven", startTime: START, endTime: END },
            { ...db.deps, writeAudit: async () => { throw failure; } },
        ),
        (err) => err === failure,
    );
    assert.equal(db.state.statements.length, 2, "the batch and the rows were written inside the transaction ...");
    assert.equal(db.state.rolledBack, true, "... and rolled back with it");
    assert.equal(db.state.committed, false);
});

test("if the batch insert itself fails, nothing else runs", async () => {
    const db = fakeDatabase({ failWhen: (sql) => /INSERT INTO ingestion_batch/.test(sql) });
    await assert.rejects(save(db), (err) => err.code === "23505");
    assert.equal(db.state.statements.length, 1);
    assert.equal(db.state.audits.length, 0);
    assert.equal(db.state.rolledBack, true);
});

// ---------------------------------------------------------------------------------------------
// Has this checksum already been ingested successfully?
// ---------------------------------------------------------------------------------------------

function fakeQuery(rows = []) {
    const calls = [];
    return { calls, query: async (text, params) => (calls.push({ text, params }), { rows }) };
}

test("a Successful or PartiallySuccessful batch qualifies a file to be skipped; a Failed one does not", () => {
    assert.deepEqual(SKIP_STATUSES, ["Successful", "PartiallySuccessful"]);
    assert.ok(!SKIP_STATUSES.includes("Failed"));
});

test("finds an already-ingested batch by checksum: one read-only query, checksum and statuses as parameters", async () => {
    const { query, calls } = fakeQuery([{ batch_id: BATCH_ID }]);
    const found = await findIngestedBatch(CHECKSUM, { query });

    assert.deepEqual(found, { batchId: BATCH_ID });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, [CHECKSUM, ["Successful", "PartiallySuccessful"]]);
    assert.match(calls[0].text, /FROM ingestion_batch/);
    assert.match(calls[0].text, /checksum = \$1/);
    assert.match(calls[0].text, /status = ANY\(\$2::text\[\]\)/);
    assert.match(calls[0].text, /LIMIT 1/);
    assert.doesNotMatch(calls[0].text, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
});

test("the statuses are not written into the SQL, so the query follows the one constant", () => {
    const { query, calls } = fakeQuery([]);
    return findIngestedBatch(CHECKSUM, { query }).then(() => {
        assert.doesNotMatch(calls[0].text, /Successful|PartiallySuccessful|Failed/);
    });
});

test("returns null when no such batch exists", async () => {
    assert.equal(await findIngestedBatch(CHECKSUM, { query: fakeQuery([]).query }), null);
});

test("a database failure is passed on, never answered as 'not found'", async () => {
    const failure = Object.assign(new Error("connection terminated unexpectedly"), { code: "08006" });
    await assert.rejects(
        findIngestedBatch(CHECKSUM, { query: async () => { throw failure; } }),
        (err) => err === failure,
    );
});

// ---------------------------------------------------------------------------------------------
// Unsupported files
// ---------------------------------------------------------------------------------------------

test("an unsupported file's summary is a Failed one with the file name in the message", () => {
    assert.deepEqual(buildUnsupportedFileSummary("notes.txt"), {
        status: "Failed",
        recordsProcessed: 0,
        recordsAccepted: 0,
        recordsRejected: 0,
        rejectionDetails: [],
        errorMessage: 'Unsupported file name or format: "notes.txt". Expected transactions_YYYYMMDD.csv',
    });
});

test("a file name is cleaned to plain characters and shortened to 100", () => {
    assert.equal(safeFileName("transactions_20261340.csv"), "transactions_20261340.csv");
    assert.equal(safeFileName("my report (final).csv"), "my report ?final?.csv");
    assert.equal(safeFileName("a'; DROP TABLE x; --"), "a?? DROP TABLE x? --");
    assert.equal(safeFileName("new\nline\ttab"), "new?line?tab");
    assert.equal(safeFileName("é.csv"), "?.csv");
    const long = safeFileName("a".repeat(500));
    assert.equal(long, `${"a".repeat(100)}...`);
});

test("finds an unsupported file already recorded: one read-only query, the message as a parameter", async () => {
    const message = buildUnsupportedFileSummary("notes.txt").errorMessage;
    const { query, calls } = fakeQuery([{ batch_id: BATCH_ID }]);
    assert.deepEqual(await findFailedBatchByMessage(message, { query }), { batchId: BATCH_ID });
    assert.equal(calls.length, 1);
    assert.match(calls[0].text, /^\s*SELECT\b/i);
    assert.doesNotMatch(calls[0].text, /\b(INSERT|UPDATE|DELETE)\b/i);
    assert.deepEqual(calls[0].params, [message]);
    assert.ok(!calls[0].text.includes("notes.txt"), "the message is never part of the SQL text");
});

test("an unsupported file not recorded yet gives null, and a database error is passed on", async () => {
    assert.equal(await findFailedBatchByMessage("m", { query: fakeQuery([]).query }), null);
    const failure = new Error("connection lost");
    await assert.rejects(findFailedBatchByMessage("m", { query: async () => { throw failure; } }), (err) => err === failure);
});

test("databaseFailureMessage: unreachable, failed while doing something, or the fallback for anything else", () => {
    const fallback = "generic";
    const doing = "saving the transactions";
    for (const code of ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "57P01", "53300", "08000", "08006"]) {
        assert.equal(databaseFailureMessage({ code }, doing, fallback), "The database could not be reached", code);
    }
    for (const code of ["23505", "40P01", "42P01", "22P02"]) {
        assert.equal(databaseFailureMessage({ code }, doing, fallback), "The database failed while saving the transactions", code);
    }
    for (const value of [new TypeError("x"), { code: 5 }, { code: "ENOENT" }, { code: "some-code" }, null, undefined, "text"]) {
        assert.equal(databaseFailureMessage(value, doing, fallback), fallback);
    }
});

test("databaseFailureMessage never includes the driver's message", () => {
    const err = Object.assign(new Error("duplicate key value violates unique constraint (SECRET-ID)"), { code: "23505" });
    assert.doesNotMatch(databaseFailureMessage(err, "saving the transactions", "generic"), /SECRET-ID|duplicate/);
});
