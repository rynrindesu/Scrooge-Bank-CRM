"use strict";

/**
 * Coordinates the transaction ingestion workflow triggered by SQS.
 *
 * Called by handler.js after the SQS message has been validated.
 * Uses the sftp module to connect to the mock core-banking server, retrieve
 * transaction CSV files, and process them from oldest to newest.
 *
 * CURRENT IMPLEMENTATION:
 * - Downloads transaction CSV files from SFTP.
 * - Uses the transaction-file module to calculate checksums, parse CSV data,
 *   and separate valid and rejected transaction records.
 * - Logs processing results and closes the SFTP connection.
 *
 * FUTURE CHANGES:
 * 1. S3 staging:
 *    Upload raw CSV files to S3 for storage and traceability.
 *
 * 2. Checksum-based duplicate detection:
 *    Check ingestion_batch for previously successful file checksums
 *    to prevent the same transactions from being ingested twice.
 *
 * 3. Aurora database integration:
 *    Check transaction IDs against existing records and verify account
 *    ownership before inserting valid transactions into the database.
 *
 * 4. Ingestion batch and audit logging:
 *    Record processing status, accepted/rejected counts, failures,
 *    and audit information for tracking and troubleshooting.
 *
 * 5. Final error handling:
 *    Record permanent file failures as Failed ingestion batches.
 *    Handle temporary SFTP/database failures appropriately so SQS
 *    retries when needed without duplicating successful transactions.
 *
 * AWS DEPLOYMENT:
 * - Configure Lambda networking, IAM permissions, environment variables,
 *   and access to SFTP, S3, Secrets Manager, and Aurora.
 * - Review SFTP server identity verification before deployment.
 *
 * Most future functionality will be implemented in separate modules,
 * with ingest.js updated to coordinate them.
 */

const { getSftpCredentials, connectSftp } = require("./sftp");
const { readTransactionFile } = require("./transaction-file");
const { logger: defaultLogger } = require("./logger");

/**
 * Dependencies are passed in so tests can replace the SFTP connection and the clock.
 * @param {{ getCredentials?: Function, connect?: Function, now?: () => Date, logger?: object }} deps
 */
function createProcessMessage({
    getCredentials = getSftpCredentials,
    connect = connectSftp,
    now = () => new Date(),
    logger = defaultLogger,
} = {}) {
    // Log what happened to one file. Counts only: no row contents, so no personal data.
    function logFileResult(file, result) {
        if (result.fileError) {
            logger.error("Transaction file could not be read", {
                fileName: file.name,
                checksum: result.checksum,
                failureKind: "invalid_file",
                reason: result.fileError.kind,
                cause: result.fileError.cause && result.fileError.cause.code,
            });
            return;
        }
        logger.info("Transaction file validated", {
            fileName: file.name,
            checksum: result.checksum,
            recordsProcessed: result.recordsProcessed,
            recordsAccepted: result.accepted.length,
            recordsRejected: result.rejected.length,
        });
    }

    /**
     * @param {{ triggeredBy: 'EventDriven'|'Admin', requestedBy: string|null, requestId: string }} message
     */
    return async function processMessage(message) {
        logger.info("Ingestion run started", { triggeredBy: message.triggeredBy });

        const credentials = await getCredentials();
        const sftp = await connect(credentials);
        try {
            const files = await sftp.listFiles(); // oldest first
            logger.info("Transaction files found", { fileCount: files.length });

            for (const file of files) {
                const content = await sftp.download(file);
                // Later steps: skip if the checksum was already ingested, then stage the raw file in S3.
                const result = readTransactionFile(content, { fileDate: file.fileDate, now: now() });
                logFileResult(file, result);
                // Later steps: write the accepted records, the batch and the audit entry in one transaction.
            }
        } finally {
            await sftp.close();
        }
    };
}

module.exports = { createProcessMessage, processMessage: createProcessMessage() };
