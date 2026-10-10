"use strict";


/**
 * Stores original transaction CSV files in S3 before they are parsed or validated.
 *
 * Each file is uploaded using the exact bytes downloaded from SFTP. This preserves
 * the original input for auditing, troubleshooting, and potential reprocessing.
 * The S3 object key is returned to the ingestion workflow and recorded in
 * IngestionBatch.source_file.
 *
 * Storage location:
 * - Bucket: Configured through RAW_BUCKET (required).
 * - Key: raw/transactions/YYYY/MM/DD/<filename>.
 * - Date: Derived from the transaction filename (transactions_YYYYMMDD.csv).
 *
 * Environment configuration:
 * - AWS: Uses the standard S3 endpoint and the Lambda's IAM role.
 * - Local: Uses MinIO through S3_ENDPOINT and local AWS SDK credentials.
 * - The AWS SDK manages credentials; this module does not handle them directly.
 *
 * This module only uploads files using PutObject. It does not parse CSV content,
 * check for existing files, or manage ingestion records in the database.
 * Encryption and object versioning are configured at the S3 bucket level.
 */

const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { getConfig } = require("@crm/shared/config");
const { StorageError } = require("../errors");
const { fileDateFromName } = require("../sftp/files");
const { logger: defaultLogger } = require("../logger");

const KEY_PREFIX = "raw/transactions";

/**
 * raw/transactions/2026/10/04/transactions_20261004.csv for "transactions_20261004.csv".
 * @throws {StorageError} kind "invalid_name" when the name is not a valid transaction file name (including
 *   a date that does not exist). Files like that never get this far: the SFTP listing already ignores them.
 */
function buildRawKey(fileName) {
    const fileDate = typeof fileName === "string" ? fileDateFromName(fileName) : null;
    if (!fileDate) {
        throw new StorageError("invalid_name", "The file name is not a valid transaction file name");
    }
    const [year, month, day] = fileDate.split("-");
    return `${KEY_PREFIX}/${year}/${month}/${day}/${fileName}`;
}

/** The bucket and, only when it is set, the endpoint. Fails now if they are unusable, before any SFTP work. */
function readSettings(env, logger) {
    const bucket = String(env.RAW_BUCKET || "").trim();
    if (bucket === "") {
        logger.error("Raw file bucket is not configured", { missingSettings: ["RAW_BUCKET"] });
        throw new StorageError("config", "The raw file bucket is not configured", undefined, [
            { field: "RAW_BUCKET", issue: "is not set" },
        ]);
    }
    const endpoint = String(env.S3_ENDPOINT || "").trim() || undefined;
    if (endpoint) {
        try {
            new URL(endpoint); // eslint-disable-line no-new
        } catch (cause) {
            logger.error("Raw file bucket is not configured", { invalidSetting: "S3_ENDPOINT" });
            throw new StorageError("config", "The S3 endpoint is not valid", cause, [
                { field: "S3_ENDPOINT", issue: "must be a URL" },
            ]);
        }
    }
    return { bucket, endpoint };
}

/**
 * @param {{ env?: object, client?: { send: Function }, ClientClass?: Function, logger?: object }} [options]
 *   `client` / `ClientClass` / `env` / `logger` can be replaced in tests.
 * @returns {{ putRawFile: (file: { fileName: string, content: Buffer }) => Promise<{ key: string }> }}
 */
function createRawFileStore({ env = process.env, client, ClientClass = S3Client, logger = defaultLogger } = {}) {
    const { bucket, endpoint } = readSettings(env, logger);
    const s3 =
        client ||
        new ClientClass({
            region: getConfig().region,
            // MinIO has no bucket-name subdomains, so it needs path-style addresses. Never used in AWS.
            ...(endpoint && { endpoint, forcePathStyle: true }),
        });

    return {
        /**
         * Upload the file's original bytes. Returns the key, to be stored in IngestionBatch.source_file.
         * @throws {StorageError} invalid_name | upload
         */
        async putRawFile({ fileName, content }) {
            const key = buildRawKey(fileName);
            try {
                await s3.send(
                    new PutObjectCommand({
                        Bucket: bucket,
                        Key: key,
                        Body: content, // the Buffer as downloaded: not decoded, not re-encoded
                        ContentLength: content.length,
                        ContentType: "text/csv",
                    }),
                );
            } catch (cause) {
                // Only the SDK error's name and HTTP status: its message can hold bucket names, keys or request ids.
                logger.error("Raw file upload failed", {
                    kind: "upload",
                    causeName: cause && cause.name,
                    causeStatus: cause && cause.$metadata && cause.$metadata.httpStatusCode,
                });
                throw new StorageError("upload", "The raw file could not be uploaded to S3", cause);
            }
            logger.info("Raw file stored", { key });
            return { key };
        },
    };
}

module.exports = { createRawFileStore, buildRawKey, KEY_PREFIX };
