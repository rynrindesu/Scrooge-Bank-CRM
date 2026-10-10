"use strict";
/**
 * Integration test of the S3 adapter (src/storage/s3.js) against a REAL S3-compatible server: the local MinIO
 * container. Everything under test is the production adapter and the real AWS SDK.
 *
 *   npm run s3:up --workspace @crm/ingestion
 *   npm run test:integration:s3 --workspace @crm/ingestion
 *   npm run s3:down --workspace @crm/ingestion
 *
 * MinIO is local, throwaway and reachable from this computer only (127.0.0.1). It is never used in AWS.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { createLogger } = require("@crm/shared/logging");
const { createRawFileStore } = require("../../src/storage/s3");
const { StorageError } = require("../../src/errors");
const { fileDateFromName } = require("../../src/sftp/files");
const { adminClient, waitForMinio, listKeys, emptyBucket, readObject, useLocalS3Env, BUCKET } = require("./minio");

const OUTBOUND = path.join(__dirname, "..", "integration", "fixtures", "outbound");
// The files the Lambda would pick from the SFTP listing: valid names only (the decoys, such as month 13, are left out).
const TRANSACTION_FILES = fs.readdirSync(OUTBOUND).filter((name) => fileDateFromName(name) !== null).sort();

const admin = adminClient();
let restoreEnv;

function capture() {
    const lines = [];
    const logger = createLogger({ service: "integration-test", write: (l) => lines.push(JSON.parse(l)) });
    return { logger, lines };
}
const localStore = (logger = capture().logger) => createRawFileStore({ logger });
const fixture = (name) => fs.readFileSync(path.join(OUTBOUND, name));

test.before(async () => {
    await waitForMinio(admin);
});
test.beforeEach(async () => {
    restoreEnv = useLocalS3Env();
    await emptyBucket(admin);
});
test.afterEach(() => restoreEnv());
test.after(async () => {
    await emptyBucket(admin);
});

test("a file is uploaded to raw/transactions/YYYY/MM/DD/<filename> and reads back byte for byte", { timeout: 30000 }, async () => {
    const content = fixture("transactions_20261004.csv");
    const { key } = await localStore().putRawFile({ fileName: "transactions_20261004.csv", content });

    assert.equal(key, "raw/transactions/2026/10/04/transactions_20261004.csv");
    assert.deepEqual(await listKeys(admin), [key], "exactly that one object");
    const stored = await readObject(admin, key);
    assert.ok(stored.body.equals(content));
    assert.equal(stored.contentLength, content.length);
    assert.equal(stored.contentType, "text/csv");
});

test("every fixture file uploads under the key made from its own date, with its original bytes", { timeout: 60000 }, async () => {
    const store = localStore();
    const keys = [];
    for (const name of TRANSACTION_FILES) {
        const { key } = await store.putRawFile({ fileName: name, content: fixture(name) });
        keys.push(key);
        assert.ok((await readObject(admin, key)).body.equals(fixture(name)), `${name} is stored unchanged`);
    }
    const [, y, m, d] = /transactions_(\d{4})(\d{2})(\d{2})\.csv/.exec(TRANSACTION_FILES[0]);
    assert.equal(keys[0], `raw/transactions/${y}/${m}/${d}/${TRANSACTION_FILES[0]}`);
    assert.deepEqual(await listKeys(admin), [...keys].sort());
    assert.ok(TRANSACTION_FILES.includes("transactions_20261005.csv"), "the BOM + CRLF fixture is among them");
});

test("arbitrary binary content survives: every byte value, a BOM and CRLF", { timeout: 30000 }, async () => {
    const content = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a,b\r\n1,2\r\n"), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]);
    const { key } = await localStore().putRawFile({ fileName: "transactions_20260101.csv", content });
    assert.ok((await readObject(admin, key)).body.equals(content));
});

test("uploading the same file name again replaces the object at the same key", { timeout: 30000 }, async () => {
    const store = localStore();
    const { key } = await store.putRawFile({ fileName: "transactions_20261004.csv", content: Buffer.from("first") });
    await store.putRawFile({ fileName: "transactions_20261004.csv", content: Buffer.from("corrected") });
    assert.deepEqual(await listKeys(admin), [key], "one object, not two");
    assert.equal((await readObject(admin, key)).body.toString(), "corrected");
});

test("a bucket that does not exist is a safe 'upload' StorageError, and only the SDK error's name and status are logged", { timeout: 30000 }, async () => {
    restoreEnv();
    restoreEnv = useLocalS3Env({ RAW_BUCKET: "crm-no-such-bucket-here" });
    const { logger, lines } = capture();
    const err = await localStore(logger).putRawFile({ fileName: "transactions_20261004.csv", content: Buffer.from("x") }).catch((e) => e);

    assert.ok(err instanceof StorageError);
    assert.equal(err.kind, "upload");
    assert.equal(err.message, "The raw file could not be uploaded to S3");
    const entry = lines.find((l) => l.message === "Raw file upload failed");
    assert.deepEqual([entry.causeName, entry.causeStatus], ["NoSuchBucket", 404]);
    assert.doesNotMatch(JSON.stringify(lines), /crm-no-such-bucket-here|local-dev-minio/, "no bucket name or credentials in the logs");
    assert.deepEqual(await listKeys(admin), [], "nothing was stored");
});

test("wrong credentials are refused as an 'upload' StorageError, and the secret never appears in a log or message", { timeout: 30000 }, async () => {
    restoreEnv();
    restoreEnv = useLocalS3Env({ AWS_SECRET_ACCESS_KEY: "definitely-the-wrong-secret-value" });
    const { logger, lines } = capture();
    const err = await localStore(logger).putRawFile({ fileName: "transactions_20261004.csv", content: Buffer.from("x") }).catch((e) => e);

    assert.ok(err instanceof StorageError);
    assert.equal(err.kind, "upload");
    const entry = lines.find((l) => l.message === "Raw file upload failed");
    assert.equal(entry.causeStatus, 403);
    assert.doesNotMatch(JSON.stringify([err.message, lines]), /definitely-the-wrong-secret-value|local-dev-minio-secret/);
    assert.deepEqual(await listKeys(admin), []);
});

test("an unreachable S3 server is an 'upload' StorageError too", { timeout: 60000 }, async () => {
    const closedPort = await new Promise((resolve) => {
        const server = net.createServer();
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address();
            server.close(() => resolve(port));
        });
    });
    restoreEnv();
    restoreEnv = useLocalS3Env({ S3_ENDPOINT: `http://127.0.0.1:${closedPort}` });
    const { logger, lines } = capture();
    const err = await localStore(logger).putRawFile({ fileName: "transactions_20261004.csv", content: Buffer.from("x") }).catch((e) => e);
    assert.equal(err.kind, "upload");
    assert.equal(err.message, "The raw file could not be uploaded to S3");
    assert.ok(lines.some((l) => l.message === "Raw file upload failed"));
});

test("a file name with no valid date is refused before any request, and leaves nothing in the bucket", { timeout: 30000 }, async () => {
    const err = await localStore().putRawFile({ fileName: "transactions_20261340.csv", content: Buffer.from("x") }).catch((e) => e);
    assert.equal(err.kind, "invalid_name");
    assert.deepEqual(await listKeys(admin), []);
});

test("RAW_BUCKET unset stops the store from being built, before anything else", () => {
    restoreEnv();
    restoreEnv = useLocalS3Env({ RAW_BUCKET: "" });
    assert.throws(() => localStore(), (err) => err instanceof StorageError && err.kind === "config");
});

test("the bucket the tests use is the local one, not an AWS bucket", () => {
    assert.equal(BUCKET, "crm-ingestion-raw-local");
    assert.match(process.env.S3_ENDPOINT, /^http:\/\/127\.0\.0\.1:\d+$/, "a local endpoint on this computer");
});
