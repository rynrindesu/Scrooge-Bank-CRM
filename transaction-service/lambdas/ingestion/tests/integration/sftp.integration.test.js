"use strict";
/**
 * Integration test of the Lambda's SFTP and CSV code against a REAL SFTP server.
 *
 * The server is a throwaway atmoz/sftp container (local/docker-compose.sftp.yml) that serves the files in
 * tests/integration/fixtures/outbound. It is local development tooling only, not the team's mock
 * core-banking server. Everything under test is the production code: getSftpCredentials, connectSftp,
 * readTransactionFile and createProcessMessage. Only the clock is fixed, so results never depend on
 * today's date. The expected results below are written by hand from the fixtures, not computed by the code.
 *
 *   npm run sftp:up --workspace @crm/ingestion
 *   npm run test:integration --workspace @crm/ingestion
 *   npm run sftp:down --workspace @crm/ingestion
 *
 * The container is published on port 22 of this computer (override with LOCAL_SFTP_PORT if 22 is taken, for
 * example by macOS Remote Login). The port is a local-development choice only: the Lambda connects to
 * whatever host and port its crm/sftp secret holds.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { createHash } = require("node:crypto");
const SftpClient = require("ssh2-sftp-client");
const { resetConfigForTests } = require("@crm/shared/config");
const { createLogger } = require("@crm/shared/logging");
const { getSftpCredentials, connectSftp } = require("../../src/sftp");
const { readTransactionFile } = require("../../src/transaction-file");
const { createProcessMessage } = require("../../src/ingest");
const { createAccountLookup } = require("../../src/accounts");
const { SKIP_STATUSES } = require("../../src/db/ingestion-batch");
const { buildRawKey } = require("../../src/storage/s3");
const { SftpError } = require("../../src/errors");

const HOST = "127.0.0.1";
const PORT = Number(process.env.LOCAL_SFTP_PORT || 22);
const USERNAME = "crmfeed";
const PASSWORD = "change-me-local-only"; // must match local/docker-compose.sftp.yml
const FIXTURES = path.join(__dirname, "fixtures", "outbound");
// A small temporary accounts fixture. Its pair aaaaaaaa-... / bbbbbbbb-... matches the CSV fixtures.
const ACCOUNTS_FIXTURE = path.join(__dirname, "..", "fixtures", "accounts.json");
const NOW = new Date("2026-10-06T12:00:00Z"); // after every fixture date
const MESSAGE = { triggeredBy: "EventDriven", requestedBy: null, requestId: "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c" };

const AMOUNT_REASON =
    "amount: must be a positive decimal with exactly 2 decimal places and at most 13 digits before the point";
const STATUS_REASON = "status: must be Completed, Pending or Failed";
const MIXED_ACCOUNT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // every row of the mixed file, except rows 9 and 11
const mixedId = (n) => `22222222-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** What the server should serve, oldest first, and what reading each file should give. */
const EXPECTED = [
    { name: "transactions_20260930.csv", fileDate: "2026-09-30", processed: 3, accepted: 3, rejected: 0 },
    { name: "transactions_20261001.csv", fileDate: "2026-10-01", processed: 14, accepted: 2, rejected: 12 },
    { name: "transactions_20261002.csv", fileDate: "2026-10-02", fileError: "header" },
    { name: "transactions_20261003.csv", fileDate: "2026-10-03", processed: 3, accepted: 0, rejected: 3 },
    { name: "transactions_20261004.csv", fileDate: "2026-10-04", processed: 0, accepted: 0, rejected: 0 },
    { name: "transactions_20261005.csv", fileDate: "2026-10-05", processed: 2, accepted: 2, rejected: 0 },
];
const byName = (name) => EXPECTED.find((e) => e.name === name);

/** One entry per rule in the mixed file (transactions_20261001.csv), by data row number. */
const MIXED_REJECTIONS = [
    { row: 3, transactionId: mixedId(3), accountId: MIXED_ACCOUNT, reasons: ["transactionType: must be Deposit or Withdrawal"] },
    { row: 4, transactionId: mixedId(4), accountId: MIXED_ACCOUNT, reasons: [STATUS_REASON] },
    { row: 5, transactionId: mixedId(5), accountId: MIXED_ACCOUNT, reasons: [AMOUNT_REASON] },
    { row: 6, transactionId: mixedId(6), accountId: MIXED_ACCOUNT, reasons: ["amount: must be greater than zero"] },
    { row: 7, transactionId: mixedId(7), accountId: MIXED_ACCOUNT, reasons: ["date: must be a UTC timestamp like 2026-10-04T08:30:00Z"] },
    { row: 8, transactionId: mixedId(8), accountId: MIXED_ACCOUNT, reasons: ["date: must fall on the date in the file name (Singapore time)"] },
    { row: 9, transactionId: mixedId(9), accountId: null, reasons: ["accountId: is required"] },
    { row: 10, transactionId: mixedId(1), accountId: MIXED_ACCOUNT, reasons: ["transactionId: appears earlier in this file"] },
    { row: 11, transactionId: null, accountId: null, reasons: ["row: expected 7 fields but found 3"] },
    { row: 12, transactionId: mixedId(12), accountId: MIXED_ACCOUNT, reasons: ["clientId: must be a valid UUID"] },
    { row: 13, transactionId: null, accountId: MIXED_ACCOUNT, reasons: ["transactionId: must be a valid UUID"] },
    { row: 14, transactionId: mixedId(14), accountId: MIXED_ACCOUNT, reasons: [AMOUNT_REASON, STATUS_REASON] },
];

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const fixtureBytes = (name) => fs.readFileSync(path.join(FIXTURES, name));
// Computed here, not with the Lambda's own function, so the two are independent.
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Wait until something answers with an SSH banner. An open port alone only proves Docker is listening. */
function waitForSshServer(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    const attempt = () =>
        new Promise((resolve) => {
            const socket = net.connect({ host: HOST, port: PORT });
            let banner = "";
            const finish = (ok) => {
                socket.destroy();
                resolve(ok);
            };
            socket.setTimeout(2000, () => finish(false));
            socket.on("error", () => finish(false));
            socket.on("data", (chunk) => {
                banner += chunk.toString("latin1");
                if (banner.includes("SSH-")) finish(true);
            });
        });
    return (async () => {
        while (Date.now() < deadline) {
            if (await attempt()) return;
            await new Promise((r) => setTimeout(r, 500));
        }
        throw new Error(
            `No SFTP server answered on ${HOST}:${PORT}. Start the local container first:\n` +
                "  npm run sftp:up --workspace @crm/ingestion",
        );
    })();
}

function capture() {
    const lines = [];
    const logger = createLogger({ service: "integration-test", write: (l) => lines.push(JSON.parse(l)) });
    return { logger, lines };
}

/** Point the Lambda's credential loading at the local container, the same way .env does. */
function useLocalSecret(overrides = {}) {
    resetConfigForTests();
    process.env.SFTP_SECRET_ARN = "local:SFTP_SECRET_JSON";
    process.env.SFTP_SECRET_JSON = JSON.stringify({
        host: HOST,
        port: PORT,
        username: USERNAME,
        password: PASSWORD,
        ...overrides,
    });
}

/** Connect through the production code, run fn, always close. */
async function withSftp(fn) {
    useLocalSecret();
    const { logger, lines } = capture();
    const credentials = await getSftpCredentials({ logger });
    const sftp = await connectSftp(credentials, { logger });
    try {
        return await fn(sftp, lines);
    } finally {
        await sftp.close();
    }
}

async function freeClosedPort() {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, HOST, resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

test.before(async () => {
    await waitForSshServer();
});

test.after(() => {
    resetConfigForTests();
    delete process.env.SFTP_SECRET_ARN;
    delete process.env.SFTP_SECRET_JSON;
});

// ---------------------------------------------------------------------------------------------
// The server and the /outbound path
// ---------------------------------------------------------------------------------------------

test("the user is locked into its home folder and the fixtures appear at /outbound", { timeout: 30000 }, async () => {
    // A plain client, not the Lambda's code, so this shows what the server really exposes.
    const client = new SftpClient();
    await client.connect({ host: HOST, port: PORT, username: USERNAME, password: PASSWORD });
    try {
        const root = await client.list("/");
        assert.deepEqual(root.map((e) => e.name), ["outbound"], "the chroot root holds only the mounted folder");

        const outbound = await client.list("/outbound");
        assert.deepEqual(
            outbound.map((e) => e.name).sort(),
            fs.readdirSync(FIXTURES).sort(),
            "/outbound shows exactly the fixtures folder",
        );

        // The real container path is not reachable: /home/crmfeed is "/" for this user.
        await assert.rejects(client.list("/home/crmfeed/outbound"), /No such file/i);
    } finally {
        await client.end();
    }
});

test("the Lambda connects with credentials loaded the production way", { timeout: 30000 }, async () => {
    useLocalSecret();
    const credentials = await getSftpCredentials({ logger: capture().logger });
    assert.deepEqual(credentials, { host: HOST, port: PORT, username: USERNAME, password: PASSWORD });

    const { logger, lines } = capture();
    const sftp = await connectSftp(credentials, { logger });
    await sftp.close();
    assert.ok(lines.some((l) => l.message === "SFTP connected"));
});

// ---------------------------------------------------------------------------------------------
// Listing and ordering
// ---------------------------------------------------------------------------------------------

test("lists only the transaction files, oldest first, and ignores the decoys", { timeout: 30000 }, async () => {
    const files = await withSftp((sftp) => sftp.listFiles());
    assert.deepEqual(
        files.map((f) => ({ name: f.name, fileDate: f.fileDate })),
        EXPECTED.map(({ name, fileDate }) => ({ name, fileDate })),
    );
    // Ignored on purpose: README.txt, a .csv.tmp, a wrong-case name, an impossible date, a subfolder.
    const decoys = ["README.txt", "transactions_20261006.csv.tmp", "Transactions_20261007.csv", "transactions_20261340.csv", "archive"];
    for (const decoy of decoys) {
        assert.ok(fs.existsSync(path.join(FIXTURES, decoy)), `fixture ${decoy} exists`);
        assert.ok(!files.some((f) => f.name === decoy), `${decoy} is ignored`);
    }
});

// ---------------------------------------------------------------------------------------------
// Download and checksum
// ---------------------------------------------------------------------------------------------

test("every file downloads byte for byte, including the one with a BOM and CRLF", { timeout: 30000 }, async () => {
    await withSftp(async (sftp) => {
        for (const { name } of EXPECTED) {
            const downloaded = await sftp.download({ name });
            assert.ok(Buffer.isBuffer(downloaded), name);
            assert.ok(downloaded.equals(fixtureBytes(name)), `${name} arrived unchanged`);
        }
        const bom = await sftp.download({ name: "transactions_20261005.csv" });
        assert.deepEqual([...bom.subarray(0, 3)], [0xef, 0xbb, 0xbf], "the BOM survived the transfer");
        assert.ok(bom.includes(Buffer.from("\r\n")), "the CRLF line endings survived the transfer");
    });
});

test("the checksum of each downloaded file matches an independent SHA-256", { timeout: 30000 }, async () => {
    await withSftp(async (sftp) => {
        for (const { name, fileDate } of EXPECTED) {
            const result = readTransactionFile(await sftp.download({ name }), { fileDate, now: NOW });
            assert.equal(result.checksum, sha256(fixtureBytes(name)), name);
            assert.match(result.checksum, /^[0-9a-f]{64}$/);
        }
    });
});

test("a file re-published under another name has the same checksum; all other files differ", { timeout: 30000 }, async () => {
    const checksums = await withSftp(async (sftp) => {
        const out = {};
        for (const { name, fileDate } of EXPECTED) {
            out[name] = readTransactionFile(await sftp.download({ name }), { fileDate, now: NOW }).checksum;
        }
        return out;
    });
    assert.equal(checksums["transactions_20260930.csv"], checksums["transactions_20261003.csv"]);
    assert.equal(new Set(Object.values(checksums)).size, EXPECTED.length - 1, "exactly one pair is identical");
});

// ---------------------------------------------------------------------------------------------
// Row validation on the downloaded files
// ---------------------------------------------------------------------------------------------

test("the valid file is fully accepted and its records are normalised", { timeout: 30000 }, async () => {
    const result = await withSftp(async (sftp) =>
        readTransactionFile(await sftp.download({ name: "transactions_20260930.csv" }), { fileDate: "2026-09-30", now: NOW }),
    );
    assert.equal(result.fileError, null);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.accepted[0], {
        transactionId: "11111111-0000-4000-8000-000000000001",
        clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        transactionType: "Deposit",
        amount: "250.00",
        date: "2026-09-30T08:30:00.000Z",
        status: "Completed",
        rowNumber: 1,
    });
    assert.deepEqual(result.accepted.map((r) => [r.transactionType, r.amount, r.status]), [
        ["Deposit", "250.00", "Completed"],
        ["Withdrawal", "75.50", "Completed"],
        ["Deposit", "1200.00", "Pending"],
    ]);
});

test("the mixed file accepts two rows and rejects each broken row for exactly the right reason", { timeout: 30000 }, async () => {
    const result = await withSftp(async (sftp) =>
        readTransactionFile(await sftp.download({ name: "transactions_20261001.csv" }), { fileDate: "2026-10-01", now: NOW }),
    );
    assert.equal(result.fileError, null);
    assert.equal(result.recordsProcessed, 14);
    assert.deepEqual(result.accepted.map((r) => r.transactionId), [mixedId(1), mixedId(2)]);
    assert.deepEqual(result.rejected, MIXED_REJECTIONS);
});

test("every fixture gives the expected counts or file error", { timeout: 30000 }, async () => {
    await withSftp(async (sftp) => {
        for (const expected of EXPECTED) {
            const result = readTransactionFile(await sftp.download({ name: expected.name }), {
                fileDate: expected.fileDate,
                now: NOW,
            });
            if (expected.fileError) {
                assert.equal(result.fileError && result.fileError.kind, expected.fileError, expected.name);
                assert.equal(result.recordsProcessed, 0);
            } else {
                assert.equal(result.fileError, null, expected.name);
                assert.deepEqual(
                    [result.recordsProcessed, result.accepted.length, result.rejected.length],
                    [expected.processed, expected.accepted, expected.rejected],
                    expected.name,
                );
            }
        }
    });
});

test("the re-published copy is rejected row by row because its dates are on the wrong day", { timeout: 30000 }, async () => {
    const result = await withSftp(async (sftp) =>
        readTransactionFile(await sftp.download({ name: "transactions_20261003.csv" }), { fileDate: "2026-10-03", now: NOW }),
    );
    assert.equal(result.accepted.length, 0);
    assert.deepEqual(
        result.rejected.map((r) => r.reasons),
        Array(3).fill(["date: must fall on the date in the file name (Singapore time)"]),
    );
});

// ---------------------------------------------------------------------------------------------
// The whole run
// ---------------------------------------------------------------------------------------------

test("a full run reads every file in order and logs the right result for each", { timeout: 60000 }, async () => {
    useLocalSecret();
    const { logger, lines } = capture();

    // The SFTP side is real. The account lookup answers from the temporary fixture, the database knows no
    // transactions and saving is recorded instead of done (there is no database in this test); each is counted.
    const quiet = createLogger({ service: "integration-test", write() {} });
    const fixtureLookup = createAccountLookup({ mode: "stub", logger: quiet, stub: { fixturePath: ACCOUNTS_FIXTURE } });
    const calls = { lookups: 0, existing: 0 };
    const saves = [];
    const uploads = [];
    const processMessage = createProcessMessage({
        getCredentials: () => getSftpCredentials({ logger }),
        connect: (credentials) => connectSftp(credentials, { logger }),
        lookupAccounts: async (ids) => {
            calls.lookups += 1;
            return fixtureLookup(ids);
        },
        findExistingIds: async () => {
            calls.existing += 1;
            return new Set();
        },
        // Earlier batches are remembered, and the skip rule is the real one (Successful or PartiallySuccessful).
        findBatchByChecksum: async (checksum) =>
            saves.some((b) => b.checksum === checksum && SKIP_STATUSES.includes(b.summary.status)) ? { batchId: "earlier-batch" } : null,
        rawStore: {
            async putRawFile({ fileName, content }) {
                uploads.push({ fileName, content });
                return { key: buildRawKey(fileName) };
            },
        },
        saveBatch: async (batch) => {
            saves.push(batch);
            return { batchId: `batch-${saves.length}`, status: batch.summary.status };
        },
        now: () => NOW,
        logger,
    });

    await assert.doesNotReject(processMessage(MESSAGE));

    // What would be saved, from the real files: one batch per file, oldest first, with the right status and checksum.
    // The re-published copy (transactions_20261003.csv, the same bytes as the first file) is now SKIPPED, because the
    // first file was saved as Successful: so five batches, not six, and no upload for the copy.
    const processed = EXPECTED.filter((e) => e.name !== "transactions_20261003.csv");
    assert.deepEqual(
        saves.map((b) => b.summary.status),
        ["Successful", "PartiallySuccessful", "Failed", "Successful", "Successful"],
        "valid, mixed, wrong header, header only, BOM/CRLF",
    );
    assert.deepEqual(saves.map((b) => b.checksum), processed.map((e) => sha256(fixtureBytes(e.name))));
    assert.deepEqual(uploads.map((u) => u.fileName), processed.map((e) => e.name), "the copy was not uploaded");
    for (const upload of uploads) assert.ok(upload.content.equals(fixtureBytes(upload.fileName)), `${upload.fileName} uploaded byte for byte`);
    assert.deepEqual(saves.map((b) => b.sourceFile), processed.map((e) => buildRawKey(e.name)));
    assert.match(saves[2].summary.errorMessage, /^The header must contain exactly these columns/);
    assert.deepEqual(saves.map((b) => b.records.length), [3, 2, 0, 0, 2]);

    // Three files still have records left after the CSV rules (valid, mixed, BOM/CRLF); the others
    // have none to check. Each of those three costs one lookup and one query, however many rows it has.
    assert.deepEqual(calls, { lookups: 3, existing: 3 });

    assert.equal(lines.find((l) => l.message === "Transaction files found").fileCount, EXPECTED.length);

    const perFile = lines.filter((l) => l.message === "Transaction file validated" || l.message === "Transaction file could not be read");
    assert.deepEqual(perFile.map((l) => l.fileName), processed.map((e) => e.name), "oldest first, without the skipped copy");

    // The copy is logged as skipped instead, with the checksum it shares with the first file.
    const skipped = lines.filter((l) => l.message === "File already ingested; skipped");
    assert.deepEqual(skipped.map((l) => l.fileName), ["transactions_20261003.csv"]);
    assert.equal(skipped[0].checksum, sha256(fixtureBytes("transactions_20260930.csv")));

    for (const entry of perFile) {
        const expected = byName(entry.fileName);
        assert.equal(entry.checksum, sha256(fixtureBytes(entry.fileName)), entry.fileName);
        if (expected.fileError) {
            assert.equal(entry.level, "error");
            assert.equal(entry.failureKind, "invalid_file");
            assert.equal(entry.reason, expected.fileError);
        } else {
            assert.equal(entry.level, "info");
            assert.deepEqual(
                [entry.recordsProcessed, entry.recordsAccepted, entry.recordsRejected],
                [expected.processed, expected.accepted, expected.rejected],
                entry.fileName,
            );
        }
    }
    assert.doesNotMatch(JSON.stringify(lines), new RegExp(PASSWORD), "the password is never logged");
    assert.doesNotMatch(JSON.stringify(lines), /aaaaaaaa-aaaa|bbbbbbbb-bbbb|22222222-0000/, "no transaction data is logged");
});

// ---------------------------------------------------------------------------------------------
// Failures against the real server
// ---------------------------------------------------------------------------------------------

test("a wrong password is reported as an authentication failure", { timeout: 30000 }, async () => {
    const { logger, lines } = capture();
    await assert.rejects(
        connectSftp({ host: HOST, port: PORT, username: USERNAME, password: "not-the-password" }, { logger }),
        (err) => err instanceof SftpError && err.kind === "connect" && err.message === "Could not connect to the SFTP server",
    );
    assert.equal(lines.find((l) => l.message === "SFTP connection failed").reason, "authentication_failed");
    assert.doesNotMatch(JSON.stringify(lines), /not-the-password/);
});

test("a port nobody listens on is reported as a refused connection", { timeout: 30000 }, async () => {
    const { logger, lines } = capture();
    const port = await freeClosedPort();
    await assert.rejects(
        connectSftp({ host: HOST, port, username: USERNAME, password: PASSWORD }, { logger }),
        (err) => err instanceof SftpError && err.kind === "connect",
    );
    assert.equal(lines.find((l) => l.message === "SFTP connection failed").reason, "connection_refused");
});

test("downloading a file that does not exist is a safe download error", { timeout: 30000 }, async () => {
    await withSftp(async (sftp, lines) => {
        await assert.rejects(
            sftp.download({ name: "transactions_29991231.csv" }),
            (err) => err instanceof SftpError && err.kind === "download" && err.message === "Could not download a file from the SFTP server",
        );
        const entry = lines.find((l) => l.message === "SFTP file download failed");
        assert.equal(entry.fileName, "transactions_29991231.csv");
        assert.match(entry.causeMessage, /No such file/i);
    });
});

test("connections can be opened and closed repeatedly", { timeout: 60000 }, async () => {
    for (let i = 0; i < 4; i += 1) {
        const files = await withSftp((sftp) => sftp.listFiles());
        assert.equal(files.length, EXPECTED.length, `round ${i + 1}`);
    }
});
