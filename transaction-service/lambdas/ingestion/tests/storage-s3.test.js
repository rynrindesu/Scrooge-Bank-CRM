"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resetConfigForTests } = require("@crm/shared/config");
const { createLogger } = require("@crm/shared/logging");
const { createRawFileStore, buildRawKey, KEY_PREFIX } = require("../src/storage/s3");
const { StorageError } = require("../src/errors");

const FILE = "transactions_20261004.csv";

function capture() {
    const lines = [];
    const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
    return { logger, lines };
}

/** A stand-in for the S3 client that records every command it is sent. */
function fakeClient({ fail } = {}) {
    const sent = [];
    return {
        sent,
        client: {
            async send(command) {
                sent.push(command);
                if (fail) throw fail;
                return {};
            },
        },
    };
}

const ENV = { RAW_BUCKET: "crm-ingestion-raw-local" };
const storeWith = (client, env = ENV) => createRawFileStore({ env, client, logger: capture().logger });

function thrown(fn) {
    try {
        fn();
    } catch (err) {
        return err;
    }
    assert.fail("expected an error");
}

// ---------------------------------------------------------------------------------------------
// The key: raw/transactions/YYYY/MM/DD/<filename>, the date from the file name
// ---------------------------------------------------------------------------------------------

test("the key is raw/transactions/YYYY/MM/DD/<filename>, with the date taken from the file name", () => {
    assert.equal(KEY_PREFIX, "raw/transactions");
    assert.equal(buildRawKey("transactions_20261004.csv"), "raw/transactions/2026/10/04/transactions_20261004.csv");
    assert.equal(buildRawKey("transactions_20260101.csv"), "raw/transactions/2026/01/01/transactions_20260101.csv");
    assert.equal(buildRawKey("transactions_20261231.csv"), "raw/transactions/2026/12/31/transactions_20261231.csv");
    assert.equal(buildRawKey("transactions_20240229.csv"), "raw/transactions/2024/02/29/transactions_20240229.csv"); // leap day
});

test("a file name without a valid calendar date has no key, and the error is a clear StorageError", () => {
    for (const name of [
        "transactions_20261340.csv", // month 13
        "transactions_20260230.csv", // 30 February
        "transactions_20250229.csv", // not a leap year
        "transactions_00000000.csv",
        "transactions_2026104.csv",
        "Transactions_20261004.csv",
        "transactions_20261004.csv.tmp",
        "transactions_20261004.CSV",
        "../transactions_20261004.csv",
        "archive/transactions_20261004.csv",
        "",
        undefined,
        null,
        42,
    ]) {
        const err = thrown(() => buildRawKey(name));
        assert.ok(err instanceof StorageError, String(name));
        assert.equal(err.kind, "invalid_name", String(name));
        assert.equal(err.message, "The file name is not a valid transaction file name");
    }
});

test("an invalid file name never reaches S3", async () => {
    const { client, sent } = fakeClient();
    const store = storeWith(client);
    await assert.rejects(store.putRawFile({ fileName: "transactions_20261340.csv", content: Buffer.from("x") }), (err) => err.kind === "invalid_name");
    assert.equal(sent.length, 0);
});

// ---------------------------------------------------------------------------------------------
// The upload
// ---------------------------------------------------------------------------------------------

test("uploads once, with PutObject only, to the configured bucket and the computed key", async () => {
    const { client, sent } = fakeClient();
    const { key } = await storeWith(client).putRawFile({ fileName: FILE, content: Buffer.from("a,b\n1,2\n") });

    assert.equal(key, "raw/transactions/2026/10/04/transactions_20261004.csv");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].constructor.name, "PutObjectCommand", "no exists-check, no listing, no read: the role may only put");
    assert.equal(sent[0].input.Bucket, "crm-ingestion-raw-local");
    assert.equal(sent[0].input.Key, key);
});

test("the original bytes are sent untouched: a BOM, CRLF line endings and arbitrary binary", async () => {
    const original = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]), // UTF-8 BOM
        Buffer.from("transactionId,clientId\r\nx,y\r\n"),
        Buffer.from(Array.from({ length: 256 }, (_, i) => i)), // every byte value
    ]);
    const copy = Buffer.from(original);
    const { client, sent } = fakeClient();
    await storeWith(client).putRawFile({ fileName: FILE, content: original });

    const input = sent[0].input;
    assert.ok(Buffer.isBuffer(input.Body), "a Buffer, not a string: nothing is decoded or re-encoded");
    assert.ok(input.Body.equals(copy));
    assert.equal(input.ContentLength, copy.length);
    assert.ok(original.equals(copy), "the caller's buffer is not changed");
});

test("the request holds exactly the bucket, key, body and content headers: no encryption or other options", async () => {
    const { client, sent } = fakeClient();
    await storeWith(client).putRawFile({ fileName: FILE, content: Buffer.from("x") });
    assert.deepEqual(Object.keys(sent[0].input).sort(), ["Body", "Bucket", "ContentLength", "ContentType", "Key"]);
    assert.equal(sent[0].input.ContentType, "text/csv");
});

test("a successful upload logs the key and nothing else", async () => {
    const { client } = fakeClient();
    const { logger, lines } = capture();
    await createRawFileStore({ env: ENV, client, logger }).putRawFile({ fileName: FILE, content: Buffer.from("SECRET-CSV-CONTENT") });
    const entry = lines.find((l) => l.message === "Raw file stored");
    assert.deepEqual(Object.keys(entry).sort(), ["key", "level", "message", "service", "timestamp"]);
    assert.doesNotMatch(JSON.stringify(lines), /SECRET-CSV-CONTENT|crm-ingestion-raw-local/);
});

// ---------------------------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------------------------

test("an upload failure is a StorageError with fixed wording, keeping the cause", async () => {
    const cause = Object.assign(new Error("Access Denied for arn:aws:s3:::crm-ingestion-raw-123456789012/raw/x SECRET-REQUEST-ID"), {
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403 },
    });
    const { client } = fakeClient({ fail: cause });
    const { logger, lines } = capture();
    const err = await createRawFileStore({ env: ENV, client, logger })
        .putRawFile({ fileName: FILE, content: Buffer.from("x") })
        .catch((e) => e);

    assert.ok(err instanceof StorageError);
    assert.equal(err.kind, "upload");
    assert.equal(err.message, "The raw file could not be uploaded to S3");
    assert.equal(err.cause, cause);
    assert.doesNotMatch(err.message, /arn:|123456789012|SECRET/);

    const entry = lines.find((l) => l.message === "Raw file upload failed");
    assert.deepEqual(Object.keys(entry).sort(), ["causeName", "causeStatus", "kind", "level", "message", "service", "timestamp"]);
    assert.deepEqual([entry.causeName, entry.causeStatus], ["AccessDenied", 403]);
    assert.doesNotMatch(JSON.stringify(lines), /arn:aws|123456789012|SECRET-REQUEST-ID|crm-ingestion-raw/);
});

test("anything the client throws, even a plain string, becomes the same safe StorageError", async () => {
    for (const thrownValue of ["boom SECRET", new TypeError("SECRET-TEXT"), undefined]) {
        const { client } = fakeClient({ fail: thrownValue === undefined ? Object.assign(new Error(), { message: "" }) : thrownValue });
        const { logger, lines } = capture();
        const err = await createRawFileStore({ env: ENV, client, logger }).putRawFile({ fileName: FILE, content: Buffer.from("x") }).catch((e) => e);
        assert.equal(err.kind, "upload");
        assert.doesNotMatch(JSON.stringify([err.message, lines]), /SECRET/);
    }
});

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

test("RAW_BUCKET is required: missing or blank stops the run before anything is uploaded", () => {
    for (const env of [{}, { RAW_BUCKET: "" }, { RAW_BUCKET: "   " }, { RAW_BUCKET: undefined }]) {
        let built = false;
        const { logger, lines } = capture();
        const err = thrown(() =>
            createRawFileStore({ env, logger, ClientClass: class { constructor() { built = true; } } }),
        );
        assert.ok(err instanceof StorageError);
        assert.equal(err.kind, "config");
        assert.equal(err.message, "The raw file bucket is not configured");
        assert.deepEqual(err.details, [{ field: "RAW_BUCKET", issue: "is not set" }]);
        assert.equal(built, false, "no S3 client was created");
        assert.deepEqual(lines.find((l) => l.level === "error").missingSettings, ["RAW_BUCKET"]);
    }
});

test("an S3_ENDPOINT that is not a URL is a configuration error", () => {
    const err = thrown(() => createRawFileStore({ env: { ...ENV, S3_ENDPOINT: "not a url" }, logger: capture().logger }));
    assert.equal(err.kind, "config");
    assert.deepEqual(err.details, [{ field: "S3_ENDPOINT", issue: "must be a URL" }]);
});

test("with S3_ENDPOINT (local MinIO) the client uses that endpoint with path-style addressing", () => {
    let options;
    createRawFileStore({
        env: { ...ENV, S3_ENDPOINT: "http://127.0.0.1:9100" },
        logger: capture().logger,
        ClientClass: class { constructor(o) { options = o; } },
    });
    assert.equal(options.endpoint, "http://127.0.0.1:9100");
    assert.equal(options.forcePathStyle, true);
});

test("without S3_ENDPOINT (AWS) the client has no endpoint override and no path-style option", () => {
    for (const S3_ENDPOINT of [undefined, "", "   "]) {
        let options;
        createRawFileStore({
            env: { ...ENV, S3_ENDPOINT },
            logger: capture().logger,
            ClientClass: class { constructor(o) { options = o; } },
        });
        assert.ok(!("endpoint" in options) && !("forcePathStyle" in options), JSON.stringify(S3_ENDPOINT));
    }
});

test("the region comes from the shared configuration, and no credentials are ever passed to the client", () => {
    const saved = process.env.AWS_REGION;
    try {
        for (const [env, expected] of [[undefined, "ap-southeast-1"], ["eu-west-1", "eu-west-1"]]) {
            if (env === undefined) delete process.env.AWS_REGION;
            else process.env.AWS_REGION = env;
            resetConfigForTests();
            let options;
            createRawFileStore({ env: ENV, logger: capture().logger, ClientClass: class { constructor(o) { options = o; } } });
            assert.equal(options.region, expected);
            assert.ok(!("credentials" in options), "the SDK finds credentials itself (the Lambda role, or the local environment)");
        }
    } finally {
        if (saved === undefined) delete process.env.AWS_REGION;
        else process.env.AWS_REGION = saved;
        resetConfigForTests();
    }
});

test("an injected client is used instead of building one", async () => {
    let built = false;
    const { client, sent } = fakeClient();
    const store = createRawFileStore({ env: ENV, client, logger: capture().logger, ClientClass: class { constructor() { built = true; } } });
    await store.putRawFile({ fileName: FILE, content: Buffer.from("x") });
    assert.equal(built, false);
    assert.equal(sent.length, 1);
});
