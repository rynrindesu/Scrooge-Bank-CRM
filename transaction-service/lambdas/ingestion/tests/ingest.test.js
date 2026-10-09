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
function setup({ files = [], sftpOptions, connect, getCredentials, lookupAccounts, findExistingIds, existingIds = [] } = {}) {
    const lines = [];
    const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
    const { sftp, events } = fakeSftp(files, sftpOptions);

    const quiet = createLogger({ service: "test", write() {} });
    const fixtureLookup = createAccountLookup({ mode: "stub", logger: quiet, stub: { fixturePath: ACCOUNTS_FIXTURE } });
    const calls = { lookups: [], existing: [] };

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
        now: () => NOW,
        logger,
    });
    return { processMessage, lines, events, calls };
}

const find = (lines, message) => lines.filter((l) => l.message === message);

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

test("an SFTP connection failure is rethrown so SQS can retry", async () => {
    const failure = new SftpError("connect", "Could not connect to the SFTP server");
    const { processMessage } = setup({
        connect: async () => {
            throw failure;
        },
    });
    await assert.rejects(processMessage(MESSAGE), (err) => err === failure);
});

test("a credentials failure is rethrown and no connection is attempted", async () => {
    let connected = false;
    const { processMessage } = setup({
        getCredentials: async () => {
            throw new SftpError("credentials", "Could not load the SFTP credentials");
        },
        connect: async () => {
            connected = true;
        },
    });
    await assert.rejects(processMessage(MESSAGE), (err) => err.kind === "credentials");
    assert.equal(connected, false);
});

test("a listing or download failure is rethrown and the connection is still closed", async () => {
    const listing = setup({ failList: undefined, sftpOptions: { failList: new SftpError("list", "Could not list files on the SFTP server") } });
    await assert.rejects(listing.processMessage(MESSAGE), (err) => err.kind === "list");
    assert.equal(listing.events.at(-1), "close");

    const download = setup({
        files: [
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(2)) },
        ],
        sftpOptions: { failDownload: "transactions_20261003.csv" },
    });
    await assert.rejects(download.processMessage(MESSAGE), (err) => err.kind === "download");
    assert.equal(download.events.at(-1), "close");
    assert.ok(!download.events.includes("download transactions_20261004.csv"), "later files are not read after a failure");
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

test("the account lookup is settled before any SFTP work: an unset ACCOUNT_LOOKUP_MODE stops the run", async () => {
    const saved = process.env.ACCOUNT_LOOKUP_MODE;
    delete process.env.ACCOUNT_LOOKUP_MODE;
    try {
        const lines = [];
        const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
        const events = [];
        // No lookupAccounts is passed in, so the real one is built from the environment.
        const processMessage = createProcessMessage({
            getCredentials: async () => {
                events.push("credentials");
                return CREDENTIALS;
            },
            connect: async () => {
                events.push("connect");
            },
            findExistingIds: async () => new Set(),
            now: () => NOW,
            logger,
        });
        await assert.rejects(processMessage(MESSAGE), (err) => err instanceof AccountLookupError && err.kind === "config");
        assert.deepEqual(events, [], "neither credentials nor SFTP were touched");
    } finally {
        if (saved !== undefined) process.env.ACCOUNT_LOOKUP_MODE = saved;
    }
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

test("an unavailable account lookup is rethrown, stops later files and still closes the connection", async () => {
    const failure = new AccountLookupError("unavailable", "The account lookup request failed");
    const { processMessage, events } = setup({
        files: [
            { file: f("2026-10-03"), content: csv(line(1, { date: "2026-10-03T08:00:00Z" })) },
            { file: f("2026-10-04"), content: csv(line(2)) },
        ],
        lookupAccounts: async () => {
            throw failure;
        },
    });
    await assert.rejects(processMessage(MESSAGE), (err) => err === failure);
    assert.equal(events.at(-1), "close");
    assert.ok(!events.includes("download transactions_20261004.csv"), "later files are not read after the failure");
});

test("a database failure is rethrown and the connection is still closed", async () => {
    const failure = new Error("connection to the database was lost");
    const { processMessage, events } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1)) }],
        findExistingIds: async () => {
            throw failure;
        },
    });
    await assert.rejects(processMessage(MESSAGE), (err) => err === failure);
    assert.equal(events.at(-1), "close");
});

test("logs from the account and database checks hold no transaction data", async () => {
    const { processMessage, lines } = setup({
        files: [{ file: f("2026-10-04"), content: csv(line(1, { account: UNKNOWN_ACCOUNT }), line(2, { account: OTHER_CLIENT_ACCOUNT })) }],
        existingIds: ["00000000-0000-4000-8000-000000000001"],
    });
    await processMessage(MESSAGE);
    assert.doesNotMatch(JSON.stringify(lines), /12345678-1234|dddddddd-dddd|eeeeeeee-eeee|aaaaaaaa-aaaa|00000000-0000-4000/);
});
