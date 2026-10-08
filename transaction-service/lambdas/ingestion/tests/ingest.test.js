"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLogger } = require("@crm/shared/logging");
const { createProcessMessage } = require("../src/ingest");
const { sha256Hex } = require("../src/transaction-file/checksum");
const { SftpError } = require("../src/errors");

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

function setup({ files = [], sftpOptions, connect, getCredentials } = {}) {
    const lines = [];
    const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
    const { sftp, events } = fakeSftp(files, sftpOptions);
    const processMessage = createProcessMessage({
        getCredentials: getCredentials || (async () => CREDENTIALS),
        connect: connect || (async (credentials) => {
            events.push(`connect ${credentials.username}`);
            return sftp;
        }),
        now: () => NOW,
        logger,
    });
    return { processMessage, lines, events };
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
