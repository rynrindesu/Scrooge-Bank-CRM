"use strict";

/**
 * Helpers for tests that use the local MinIO container (local/docker-compose.s3.yml). Test-side only: the
 * Lambda's own code never lists, reads or deletes objects; these helpers do that to inspect and clean up.
 *
 * The port is only where the container is published on this computer (default 9100, override with LOCAL_S3_PORT),
 * and the credentials are the dummy ones in the Compose file. Nothing here is used in AWS.
 */
const {
    S3Client,
    HeadBucketCommand,
    ListObjectsV2Command,
    DeleteObjectsCommand,
    GetObjectCommand,
} = require("@aws-sdk/client-s3");

const ENDPOINT = `http://127.0.0.1:${process.env.LOCAL_S3_PORT || 9100}`;
const BUCKET = "crm-ingestion-raw-local"; // created by the container when it starts
const ACCESS_KEY = "local-dev-minio"; // must match local/docker-compose.s3.yml
const SECRET_KEY = "local-dev-minio-secret";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A client for inspecting and cleaning the bucket, with the container's root credentials. */
function adminClient() {
    return new S3Client({
        region: "ap-southeast-1",
        endpoint: ENDPOINT,
        forcePathStyle: true,
        credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
        maxAttempts: 1,
    });
}

/**
 * Wait until MinIO is up and the bucket exists. The image first starts a temporary server to create the bucket
 * and then restarts, so a single "ready" answer is not enough: it must answer twice, 1.5 seconds apart.
 */
async function waitForMinio(client, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    const answers = async () => {
        try {
            await client.send(new HeadBucketCommand({ Bucket: BUCKET }));
            return true;
        } catch {
            return false;
        }
    };
    while (Date.now() < deadline) {
        if ((await answers()) && (await sleep(1500), await answers())) return;
        await sleep(500);
    }
    throw new Error(
        `The local S3 server (MinIO) did not answer on ${ENDPOINT} with the bucket ${BUCKET}. Start it first:\n` +
            "  npm run s3:up --workspace @crm/ingestion",
    );
}

async function listKeys(client, prefix = "") {
    const keys = [];
    let token;
    do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }));
        for (const object of page.Contents || []) keys.push(object.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
}

/** Delete everything in the bucket, so each test starts from an empty one. */
async function emptyBucket(client) {
    const keys = await listKeys(client);
    if (keys.length === 0) return;
    await client.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
}

async function readObject(client, key) {
    const out = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    return {
        body: Buffer.from(await out.Body.transformToByteArray()),
        contentType: out.ContentType,
        contentLength: out.ContentLength,
    };
}

/**
 * Point the Lambda's S3 settings (RAW_BUCKET, S3_ENDPOINT and the standard AWS credential variables) at the local
 * container, as .env would. Returns a function that puts the previous values back.
 */
function useLocalS3Env(overrides = {}) {
    const values = {
        RAW_BUCKET: BUCKET,
        S3_ENDPOINT: ENDPOINT,
        AWS_ACCESS_KEY_ID: ACCESS_KEY,
        AWS_SECRET_ACCESS_KEY: SECRET_KEY,
        ...overrides,
    };
    const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    Object.assign(process.env, values);
    return () => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    };
}

module.exports = { ENDPOINT, BUCKET, ACCESS_KEY, SECRET_KEY, adminClient, waitForMinio, listKeys, emptyBucket, readObject, useLocalS3Env };
