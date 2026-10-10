"use strict";
/**
 * Downloads the uploaded ID image. In AWS the Lambda's IAM role provides access.
 * Locally, S3_ENDPOINT points at MinIO, which needs its own (dummy, local-only)
 * credentials: S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY. Those are kept separate
 * from the normal AWS credentials so TEXTRACT_MODE=live still uses your AWS profile.
 */
const { getConfig } = require("@crm/shared/config");
const { getSettings } = require("./settings");

let client;

function getClient() {
    if (!client) {
        const { S3Client } = require("@aws-sdk/client-s3");
        const { s3Endpoint } = getSettings();
        client = new S3Client({
            region: getConfig().region,
            ...(s3Endpoint && {
                endpoint: s3Endpoint,
                forcePathStyle: true,
                credentials: {
                    accessKeyId: process.env.S3_ACCESS_KEY_ID,
                    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
                },
            }),
        });
    }
    return client;
}

class FileTooLargeError extends Error {
    constructor(message) {
        super(message);
        this.name = "FileTooLargeError";
    }
}

/** The object's bytes, refusing anything over maxBytes before reading it. */
async function getObjectBytes(bucket, key, { maxBytes }) {
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    const out = await getClient().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (out.ContentLength > maxBytes) {
        if (out.Body && typeof out.Body.destroy === "function") out.Body.destroy();
        throw new FileTooLargeError(`Object is ${out.ContentLength} bytes`);
    }
    return Buffer.from(await out.Body.transformToByteArray());
}

module.exports = { getObjectBytes, getClient, FileTooLargeError };
