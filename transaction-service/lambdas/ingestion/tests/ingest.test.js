"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createLogger } = require("@crm/shared/logging");
const { createProcessMessage } = require("../src/ingest");
const { createAccountLookup } = require("../src/accounts");
const { sha256Hex } = require("../src/transaction-file/checksum");
const { SftpError, AccountLookupError } = require("../src/errors");

// A small temporary fixture of accounts. The official one belongs to the mock core-banking work.
const ACCOUNTS_FIXTURE = path.join(__dirname, "fixtures", "accounts.json");

const NOW = new Date("2026-10-06T12:00:00Z");
const MESSAGE = { triggeredBy: "EventDriven", requestedBy: null, requestId: "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c" };
const HEADER = "transactionId,clientId,accountId,transactionType,amount,date,status";
const CREDENTIALS = { host: "sftp.internal.example", port: 22, username: "crmfeed", password: "pa55-w0rd-MARKER" };

const line = (n, overrides = {}) => {
    const f = {
        id: `00000000-0000-4000-8000-00000000000${n}`,
        client: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        account: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        type: "Deposit",
        amount: "250.00",
        date: "2026-10-04T08:30:00Z",
        status: "Completed",
        ...overrides,
    };
    return [f.id, f.client, f.account, f.type, f.amount, f.date, f.status].join(",");
};
const csv = (...lines) => Buffer.from(`${HEADER}\n${lines.join("\n")}\n`);

const f = (date) => ({ name: `transactions_${date.replaceAll("-", "")}.csv`, fileDate: date });

/** An SFTP stand-in that serves `files` ({ file, content }) in the order given and records what happens. */
function fakeSftp(files, { failDownload, failList } = {}) {
    const events = [];
    return {
        events,
        sftp: {
            async listFiles() {
                events.push("list");
                if (failList) throw failList;
                return files.map((x) => x.file);
            },
            async download(file) {
                events.push(`download ${file.name}`);
                if (failDownload === file.name) throw new SftpError("download", "Could not download a file from the SFTP server");
                return files.find((x) => x.file.name === file.name).content;
            },
            async close() {
                events.push("close");
            },
        },
    };
}

/**
 * By default the account lookup answers from the temporary fixture and the database knows no transactions
 * (`existingIds` lists the ones it does). Both are recorded in `calls`, one entry per call, holding the IDs asked about.
 */
function setup({ files = [], sftpOptions, connect, getCredentials, lookupAccounts, findExistingIds, existingIds = [], saveBatch } = {}) {
    const lines = [];
    const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
    const { sftp, events } = fakeSftp(files, sftpOptions);

    const quiet = createLogger({ service: "test", write() {} });
    const fixtureLookup = createAccountLookup({ mode: "stub", logger: quiet, stub: { fixturePath: ACCOUNTS_FIXTURE } });
    const calls = { lookups: [], existing: [] };
    // Batches are not saved to a database here: every request is recorded in `saves` (see saveFake below).
    const saves = [];
    const saveFake = async (batch) => {
        saves.push(batch);
        return { batchId: `batch-${saves.length}`, status: batch.summary.status };
    };

    const processMessage = createProcessMessage({
        getCredentials: getCredentials || (async () => CREDENTIALS),
        connect: connect || (async (credentials) => {
            events.push(`connect ${credentials.username}`);
            return sftp;
        }),
        lookupAccounts:
            lookupAccounts ||
            (async (ids) => {
                calls.lookups.push([...ids]);
                return fixtureLookup(ids);
            }),
        findExistingIds:
            findExistingIds ||
            (async (ids) => {
                calls.existing.push([...ids]);
                return new Set(existingIds);
            }),
        saveBatch: saveBatch ? (batch) => saveBatch(batch, saveFake) : saveFake,
        now: () => NOW,
        logger,
    });
    return { processMessage, lines, events, calls, saves };
}

const find = (lines, message) => lines.filter((l) => l.message === message);
const failedBatches = (saves) => saves.filter((b) => b.summary.status === "Failed");

test("connects, reads each file oldest first, and closes the connection", async () => {
    const { processMessage, events } = setup({
        files: [
            { file: f("2026-10-02"), content: csv(line(1, { date: "2026-10-02T08:00:00Z" })) },
            { file: f("2026-10-03"), content: csv(line(2, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(3)) },
        ],
    });
    await processMessage(MESSAGE);
    assert.deepEqual(events, [
        "connect crmfeed",
        "list",
        "download transactions_20261002.csv",
        "download transactions_20261003.csv",
        "download transactions_20261004.csv",
        "close",
    ]);
});

test("logs the checksum and counts for a valid file", async () => {
    const content = csv(line(1), line(2));
    const { processMessage, lines } = setup({ files: [{ file: f("2026-10-04"), content }] });
    await processMessage(MESSAGE);

    const [entry] = find(lines, "Transaction file validated");
    assert.equal(entry.fileName, "transactions_20261004.csv");
    assert.equal(entry.checksum, sha256Hex(content));
    assert.equal(entry.recordsProcessed, 2);
    assert.equal(entry.recordsAccepted, 2);
    assert.equal(entry.recordsRejected, 0);
});

test("counts accepted and rejected records in a mixed file", async () => {
    const content = csv(line(1), line(2, { amount: "oops" }), line(3, { status: "Done" }), line(4));
    const { processMessage, lines } = setup({ files: [{ file: f("2026-10-04"), content }] });
    await processMessage(MESSAGE);

    const [entry] = find(lines, "Transaction file validated");
    assert.deepEqual([entry.recordsProcessed, entry.recordsAccepted, entry.recordsRejected], [4, 2, 2]);
});

test("applies the clock and the file-name date when validating", async () => {
    // File dated after "now": every transaction on it is in the future.
    const future = f("2026-10-07");
    const content = csv(line(1, { date: "2026-10-07T01:00:00Z" }));
    const { processMessage, lines } = setup({ files: [{ file: future, content }] });
    await processMessage(MESSAGE);
    assert.equal(find(lines, "Transaction file validated")[0].recordsRejected, 1);
});

test("a file with the wrong header is logged and skipped; later files are still read", async () => {
    const badHeader = Buffer.from(`transactionId,clientId,amount\n${line(1)}\n`);
    const { processMessage, lines, events } = setup({
        files: [
            { file: f("2026-10-03"), content: badHeader },
            { file: f("2026-10-04"), content: csv(line(2)) },
        ],
    });
    await assert.doesNotReject(processMessage(MESSAGE));

    const [error] = find(lines, "Transaction file could not be read");
    assert.equal(error.level, "error");
    assert.equal(error.failureKind, "invalid_file");
    assert.equal(error.reason, "header");
    assert.equal(error.checksum, sha256Hex(badHeader));
    assert.equal(find(lines, "Transaction file validated").length, 1);
    assert.deepEqual(events.slice(-2), ["download transactions_20261004.csv", "close"]);
});

test("an unreadable, empty or malformed file is logged with its reason", async () => {
    const { processMessage, lines } = setup({
        files: [
            { file: f("2026-10-01"), content: Buffer.alloc(0) },
            { file: f("2026-10-02"), content: Buffer.from([0xff, 0xfe, 0x41]) },
            { file: f("2026-10-03"), content: Buffer.from(`${HEADER}\na,"oops\n`) },
        ],
    });
    await processMessage(MESSAGE);
    assert.deepEqual(find(lines, "Transaction file could not be read").map((l) => l.reason), ["empty", "encoding", "malformed"]);
});

test("a header-only file is valid and has no records", async () => {
    const { processMessage, lines } = setup({ files: [{ file: f("2026-10-04"), content: Buffer.from(`${HEADER}\n`) }] });
    await processMessage(MESSAGE);
    const [entry] = find(lines, "Transaction file validated");
    assert.deepEqual([entry.recordsProcessed, entry.recordsAccepted, entry.recordsRejected], [0, 0, 0]);
});

test("finding no files is not an error", async () => {
    const { processMessage, lines, events } = setup({ files: [] });
    await processMessage(MESSAGE);
    assert.equal(find(lines, "Transaction files found")[0].fileCount, 0);
    assert.deepEqual(events, ["connect crmfeed", "list", "close"]);
});

test("logs contain no credentials and no transaction data", async () => {
    const { processMessage, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1), line(2, { clientId: "LEAKY-CLIENT-ID", amount: "LEAKY-AMOUNT" })) }],
    });
    await processMessage(MESSAGE);
    const output = JSON.stringify(lines);
    assert.doesNotMatch(output, /pa55-w0rd-MARKER|sftp\.internal|LEAKY|aaaaaaaa-aaaa|00000000-0000-4000/);
});

// ---------------------------------------------------------------------------------------------
// Account and database checks
// ---------------------------------------------------------------------------------------------

const OTHER_CLIENT_ACCOUNT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // belongs to eeeeeeee-..., not aaaaaaaa-...
const UNKNOWN_ACCOUNT = "12345678-1234-4234-8234-123456789012";

test("rejects unknown accounts, ownership mismatches and existing transactions, and logs the counts", async () => {
    const content = csv(
        line(1), // valid
        line(2, { account: UNKNOWN_ACCOUNT }), // unknown account
        line(3, { account: OTHER_CLIENT_ACCOUNT }), // account of another client
        line(4), // already in the database
    );
    const { processMessage, lines } = setup({
        files: [{ file: f("2026-10-04"), content }],
        existingIds: ["00000000-0000-4000-8000-000000000004"],
    });
    await processMessage(MESSAGE);

    const [entry] = find(lines, "Transaction file validated");
    assert.deepEqual(
        [entry.recordsProcessed, entry.recordsAccepted, entry.recordsRejected],
        [4, 1, 3],
    );
    assert.deepEqual(
        [entry.accountIdsLookedUp, entry.unknownAccounts, entry.ownershipMismatches, entry.alreadyExisting],
        [3, 1, 1, 1],
    );
});

test("makes one account lookup and one database query per file, however many rows it has", async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => line(n, { account: n % 2 ? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" : "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }));
    const { processMessage, calls } = setup({ files: [{ file: f("2026-10-04"), content: csv(...rows) }] });
    await processMessage(MESSAGE);

    assert.equal(calls.lookups.length, 1);
    assert.deepEqual(calls.lookups[0].sort(), ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"], "each distinct account once");
    assert.equal(calls.existing.length, 1);
    assert.equal(calls.existing[0].length, 5, "all five transaction ids in a single query");
});

test("each file gets its own lookup and query, not one per row", async () => {
    const { processMessage, calls } = setup({
        files: [
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" }), line(2, { date: "2026-10-03T09:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(3), line(4), line(5)) },
        ],
    });
    await processMessage(MESSAGE);
    assert.equal(calls.lookups.length, 2);
    assert.equal(calls.existing.length, 2);
    assert.deepEqual(calls.existing.map((ids) => ids.length), [2, 3]);
});

test("only records that passed the CSV rules are looked up", async () => {
    const content = csv(line(1), line(2, { amount: "oops", account: OTHER_CLIENT_ACCOUNT }), line(3, { account: UNKNOWN_ACCOUNT, status: "Done" }));
    const { processMessage, calls } = setup({ files: [{ file: f("2026-10-04"), content }] });
    await processMessage(MESSAGE);
    assert.deepEqual(calls.lookups, [["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]]);
    assert.deepEqual(calls.existing, [["00000000-0000-4000-8000-000000000001"]]);
});

test("a file with no records left to check makes no lookup and no query", async () => {
    const { processMessage, calls } = setup({
        files: [
            { file: f("2026-10-01"), content: Buffer.from("transactionId,clientId\nx,y\n") }, // wrong header
            { file: f("2026-10-02"), content: Buffer.from(`${HEADER}\n`) }, // header only
            { file: f("2026-10-03"), content: csv(line(1, { amount: "bad", date: "2026-10-03T08:00:00Z" })) }, // every row fails the CSV rules
        ],
    });
    await processMessage(MESSAGE);
    assert.deepEqual(calls, { lookups: [], existing: [] });
});

test("an account in a closed or frozen state does not cause a rejection", async () => {
    const closed = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // accountStatus "Closed" in the fixture
    const { processMessage, lines } = setup({ files: [{ file: f("2026-10-04"), content: csv(line(1, { account: closed })) }] });
    await processMessage(MESSAGE);
    assert.equal(find(lines, "Transaction file validated")[0].recordsAccepted, 1);
});

test("without a lookup passed in, the run builds the real one from ACCOUNT_LOOKUP_MODE and ACCOUNTS_FIXTURE_PATH", async () => {
    const saved = { mode: process.env.ACCOUNT_LOOKUP_MODE, path: process.env.ACCOUNTS_FIXTURE_PATH };
    process.env.ACCOUNT_LOOKUP_MODE = "stub";
    process.env.ACCOUNTS_FIXTURE_PATH = ACCOUNTS_FIXTURE;
    try {
        const lines = [];
        const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
        const { sftp } = fakeSftp([{ file: f("2026-10-04"), content: csv(line(1), line(2, { account: UNKNOWN_ACCOUNT })) }]);
        const processMessage = createProcessMessage({
            getCredentials: async () => CREDENTIALS,
            connect: async () => sftp,
            findExistingIds: async () => new Set(),
            saveBatch: async (batch) => ({ batchId: "batch-1", status: batch.summary.status }),
            now: () => NOW,
            logger,
        });
        await processMessage(MESSAGE);
        const [entry] = find(lines, "Transaction file validated");
        assert.deepEqual([entry.recordsAccepted, entry.recordsRejected, entry.unknownAccounts], [1, 1, 1]);
    } finally {
        for (const [name, value] of [["ACCOUNT_LOOKUP_MODE", saved.mode], ["ACCOUNTS_FIXTURE_PATH", saved.path]]) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});

test("logs from the account and database checks hold no transaction data", async () => {
    const { processMessage, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1, { account: UNKNOWN_ACCOUNT }), line(2, { account: OTHER_CLIENT_ACCOUNT })) }],
        existingIds: ["00000000-0000-4000-8000-000000000001"],
    });
    await processMessage(MESSAGE);
    assert.doesNotMatch(JSON.stringify(lines), /12345678-1234|dddddddd-dddd|eeeeeeee-eeee|aaaaaaaa-aaaa|00000000-0000-4000/);
});

// ---------------------------------------------------------------------------------------------
// Saving each file's outcome
// ---------------------------------------------------------------------------------------------

const pgError = (code, message) => Object.assign(new Error(message), { code });
const SENSITIVE_DB_MESSAGE = 'duplicate key value violates unique constraint "transaction_pkey" Key (transaction_id)=(SECRET-TXN-ID) already exists';
const BAD_HEADER = Buffer.from("transactionId,clientId\nx,y\n");

test("each file's outcome is saved once, with its summary, accepted records, checksum, requester and times", async () => {
    const content = csv(line(1), line(2));
    const { processMessage, saves, lines } = setup({ files: [{ file: f("2026-10-04"), content }] });
    await processMessage({ triggeredBy: "Admin", requestedBy: "admin-user-1", requestId: MESSAGE.requestId });

    assert.equal(saves.length, 1);
    const [batch] = saves;
    assert.equal(batch.summary.status, "Successful");
    assert.deepEqual(
        [batch.summary.recordsProcessed, batch.summary.recordsAccepted, batch.summary.recordsRejected],
        [2, 2, 0],
    );
    assert.deepEqual(batch.records.map((r) => r.rowNumber), [1, 2], "the accepted records, still carrying their row numbers");
    assert.equal(batch.checksum, sha256Hex(content));
    assert.equal(batch.triggeredBy, "Admin");
    assert.equal(batch.requestedBy, "admin-user-1");
    assert.deepEqual([batch.startTime, batch.endTime], [NOW, NOW]);
    assert.ok(!batch.sourceFile, "the S3 key stays empty until S3 staging exists");

    const [entry] = find(lines, "Transaction file validated");
    assert.deepEqual([entry.batchId, entry.batchStatus], ["batch-1", "Successful"]);
});

test("a scheduled run saves requestedBy as null", async () => {
    const { processMessage, saves } = setup({ files: [{ file: f("2026-10-04"), content: csv(line(1)) }] });
    await processMessage(MESSAGE);
    assert.deepEqual([saves[0].triggeredBy, saves[0].requestedBy], ["EventDriven", null]);
});

test("validation outcomes are saved as results and never stop the run", async () => {
    const { processMessage, saves, events } = setup({
        files: [
            { file: f("2026-10-01"), content: BAD_HEADER }, // wrong header
            { file: f("2026-10-02"), content: csv(line(1, { amount: "oops", date: "2026-10-02T08:00:00Z" })) }, // every row rejected
            { file: f("2026-10-03"), content: csv(line(2, { date: "2026-10-03T08:00:00Z" }), line(3, { amount: "oops", date: "2026-10-03T09:00:00Z" })) }, // partly rejected
            { file: f("2026-10-04"), content: Buffer.from(`${HEADER}\n`) }, // header only
            { file: f("2026-10-05"), content: csv(line(4, { date: "2026-10-05T08:00:00Z" })) }, // fine
        ],
    });
    await processMessage(MESSAGE);

    assert.deepEqual(saves.map((b) => b.summary.status), ["Failed", "Failed", "PartiallySuccessful", "Successful", "Successful"]);
    assert.equal(events.filter((e) => e.startsWith("download")).length, 5, "every file was read");

    const [wrongHeader, allRejected, partial, headerOnly] = saves;
    assert.match(wrongHeader.summary.errorMessage, /^The header must contain exactly these columns/);
    assert.deepEqual([wrongHeader.summary.recordsProcessed, wrongHeader.records.length], [0, 0]);
    assert.equal(allRejected.summary.errorMessage, null, "the reasons are in rejection_details, so there is no error_message");
    assert.equal(allRejected.summary.rejectionDetails.length, 1);
    assert.equal(allRejected.records.length, 0);
    assert.deepEqual([partial.summary.recordsAccepted, partial.summary.recordsRejected], [1, 1]);
    assert.deepEqual([headerOnly.summary.recordsProcessed, headerOnly.records.length], [0, 0]);
    assert.ok(saves.every((b) => /^[0-9a-f]{64}$/.test(b.checksum)), "every saved file has its checksum");
});

// ---------------------------------------------------------------------------------------------
// System failures: record a Failed batch, then stop
// ---------------------------------------------------------------------------------------------

test("an unavailable account lookup records a Failed batch and stops, without throwing", async () => {
    const failure = new AccountLookupError("unavailable", "The account lookup request failed");
    const content = csv(line(2));
    const { processMessage, saves, events, lines } = setup({
        files: [
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content },
            { file: f("2026-10-05"), content: csv(line(3, { date: "2026-10-05T08:00:00Z" })) },
        ],
        lookupAccounts: (() => {
            let calls = 0;
            return async () => {
                calls += 1;
                if (calls === 2) throw failure; // the second file's lookup fails
                return { "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": { clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", accountStatus: "Active" } };
            };
        })(),
    });
    await assert.doesNotReject(processMessage(MESSAGE));

    assert.deepEqual(saves.map((b) => b.summary.status), ["Successful", "Failed"], "the first file was saved before the failure");
    const failed = saves[1];
    assert.equal(failed.summary.errorMessage, "The account lookup request failed");
    assert.deepEqual([failed.summary.recordsProcessed, failed.summary.recordsAccepted, failed.summary.recordsRejected], [0, 0, 0]);
    assert.deepEqual(failed.records ?? [], []);
    assert.equal(failed.checksum, sha256Hex(content), "the file was downloaded, so its checksum is known");

    assert.ok(!events.includes("download transactions_20261005.csv"), "the next file was not touched");
    assert.equal(events.at(-1), "close");

    // The number of files left is logged on its own, not folded into the batch's error_message.
    const [warning] = find(lines, "Run stopped after a system failure; later files were not processed");
    assert.equal(warning.notProcessedCount, 1);
    assert.deepEqual(warning.notProcessedFiles, ["transactions_20261005.csv"]);
    assert.doesNotMatch(failed.summary.errorMessage, /later|not processed|\d/);
});

test("a failure on the last file stops nothing else and logs no 'not processed' warning", async () => {
    const { processMessage, saves, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        lookupAccounts: async () => {
            throw new AccountLookupError("unavailable", "The account lookup request failed");
        },
    });
    await processMessage(MESSAGE);
    assert.equal(failedBatches(saves).length, 1);
    assert.equal(find(lines, "Run stopped after a system failure; later files were not processed").length, 0);
});

test("a database error while checking records is stored with fixed wording, never its own message", async () => {
    const { processMessage, saves, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        findExistingIds: async () => {
            throw pgError("08006", SENSITIVE_DB_MESSAGE);
        },
    });
    await processMessage(MESSAGE);

    assert.equal(saves[0].summary.status, "Failed");
    assert.equal(saves[0].summary.errorMessage, "The file could not be checked because of a system error");
    assert.doesNotMatch(JSON.stringify([saves, lines]), /SECRET-TXN-ID|duplicate key|transaction_pkey/);
});

test("a failed save records a separate Failed batch and stops, whatever the database error code is", async () => {
    // Even an integrity-violation code (23505) is a system failure here: only expected validation outcomes continue.
    const { processMessage, saves, events, lines } = setup({
        files: [
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(2)) },
        ],
        saveBatch: async (batch, ok) => {
            if (batch.summary.status !== "Failed") throw pgError("23505", SENSITIVE_DB_MESSAGE);
            return ok(batch);
        },
    });
    await assert.doesNotReject(processMessage(MESSAGE));

    assert.equal(saves.length, 1, "only the Failed batch was saved: the rolled-back one left nothing");
    assert.equal(saves[0].summary.status, "Failed");
    assert.equal(saves[0].summary.errorMessage, "The transactions could not be saved because of a system error");
    assert.deepEqual([saves[0].summary.recordsProcessed, saves[0].summary.recordsAccepted], [0, 0]);
    assert.match(saves[0].checksum, /^[0-9a-f]{64}$/);
    assert.ok(!events.includes("download transactions_20261004.csv"), "the run stopped");
    assert.equal(find(lines, "Run stopped after a system failure; later files were not processed")[0].notProcessedCount, 1);
    assert.doesNotMatch(JSON.stringify([saves, lines]), /SECRET-TXN-ID|duplicate key|transaction_pkey/);

    const log = find(lines, "Ingestion stopped by a system failure")[0];
    assert.deepEqual([log.stage, log.errorName, log.errorCode], ["save", "Error", "23505"]);
});

test("if the Failed batch cannot be recorded either, the error is thrown so SQS retries, and the connection closes", async () => {
    const outage = pgError("57P01", "terminating connection due to administrator command");
    const { processMessage, events, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        saveBatch: async () => {
            throw outage;
        },
    });
    await assert.rejects(processMessage(MESSAGE), (err) => err === outage);
    assert.equal(events.at(-1), "close");
    assert.equal(find(lines, "The failed batch could not be recorded")[0].errorCode, "57P01");
});

test("an unexpected error gets a generic stored message, not its own text", async () => {
    const { processMessage, saves, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        lookupAccounts: async () => {
            throw new TypeError("cannot read properties of undefined SECRET-INTERNAL-TEXT");
        },
    });
    await processMessage(MESSAGE);
    assert.equal(saves[0].summary.errorMessage, "The file could not be checked because of a system error");
    assert.doesNotMatch(JSON.stringify([saves, lines]), /SECRET-INTERNAL-TEXT/);
});

test("a download failure is a system failure that stops the run; a malformed file is only a result", async () => {
    // A malformed file (wrong header) first, then a download that fails: only the second stops the run.
    const { processMessage, saves, events } = setup({
        files: [
            { file: f("2026-10-02"), content: BAD_HEADER },
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(2)) },
        ],
        sftpOptions: { failDownload: "transactions_20261003.csv" },
    });
    await assert.doesNotReject(processMessage(MESSAGE));

    assert.deepEqual(saves.map((b) => b.summary.status), ["Failed", "Failed"]);
    assert.match(saves[0].summary.errorMessage, /^The header must contain exactly these columns/, "the malformed file");
    assert.equal(saves[1].summary.errorMessage, "Could not download a file from the SFTP server", "the failed download");
    assert.equal(saves[1].checksum, null, "nothing was downloaded, so there is no checksum");
    assert.ok(events.includes("download transactions_20261003.csv"));
    assert.ok(!events.includes("download transactions_20261004.csv"), "the run stopped after the download failure");
});

test("failures before any file is known record a Failed batch with no checksum and end the run", async () => {
    const cases = [
        { name: "connect", options: { connect: async () => { throw new SftpError("connect", "Could not connect to the SFTP server"); } }, message: "Could not connect to the SFTP server" },
        { name: "credentials", options: { getCredentials: async () => { throw new SftpError("credentials", "Could not load the SFTP credentials"); } }, message: "Could not load the SFTP credentials" },
        { name: "listing", options: { sftpOptions: { failList: new SftpError("list", "Could not list files on the SFTP server") } }, message: "Could not list files on the SFTP server" },
    ];
    for (const { name, options, message } of cases) {
        const { processMessage, saves, events } = setup(options);
        await assert.doesNotReject(processMessage(MESSAGE), name);

        assert.equal(saves.length, 1, name);
        assert.equal(saves[0].summary.status, "Failed", name);
        assert.equal(saves[0].summary.errorMessage, message, name);
        assert.deepEqual([saves[0].checksum, saves[0].sourceFile ?? null], [null, null], name);
        assert.deepEqual([saves[0].summary.recordsProcessed, saves[0].summary.recordsAccepted, saves[0].summary.recordsRejected], [0, 0, 0], name);
        assert.ok(!events.some((e) => e.startsWith("download")), `${name}: nothing was downloaded`);
        if (name === "listing") assert.equal(events.at(-1), "close", "the connection that was opened is closed");
    }
});

test("a configuration mistake (ACCOUNT_LOOKUP_MODE unset) is recorded as a Failed batch before any SFTP work", async () => {
    const saved = process.env.ACCOUNT_LOOKUP_MODE;
    delete process.env.ACCOUNT_LOOKUP_MODE;
    try {
        const events = [];
        const saves = [];
        const processMessage = createProcessMessage({
            getCredentials: async () => {
                events.push("credentials");
                return CREDENTIALS;
            },
            connect: async () => {
                events.push("connect");
            },
            findExistingIds: async () => new Set(),
            saveBatch: async (batch) => {
                saves.push(batch);
                return { batchId: "batch-1", status: batch.summary.status };
            },
            now: () => NOW,
            logger: createLogger({ service: "test", write() {} }),
        });
        await assert.doesNotReject(processMessage(MESSAGE));

        assert.deepEqual(events, [], "neither credentials nor SFTP were touched");
        assert.equal(saves.length, 1);
        assert.equal(saves[0].summary.status, "Failed");
        assert.equal(saves[0].summary.errorMessage, "ACCOUNT_LOOKUP_MODE must be set to stub or api");
    } finally {
        if (saved !== undefined) process.env.ACCOUNT_LOOKUP_MODE = saved;
    }
});

test("the failure log holds names, kinds and codes only, never messages or ids", async () => {
    const { processMessage, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        findExistingIds: async () => {
            throw pgError("08006", SENSITIVE_DB_MESSAGE);
        },
    });
    await processMessage(MESSAGE);
    const entry = find(lines, "Ingestion stopped by a system failure")[0];
    assert.deepEqual(Object.keys(entry).sort(), ["errorCode", "errorName", "failureKind", "level", "message", "service", "stage", "timestamp"]);
    assert.doesNotMatch(JSON.stringify(lines), /SECRET-TXN-ID|duplicate key|00000000-0000-4000|aaaaaaaa-aaaa/);
});
