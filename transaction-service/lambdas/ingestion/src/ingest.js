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
 * - Checks records that passed CSV validation against external sources:
 *   - Account lookup: check that the account exists and belongs to the client.
 *   - Database lookup: check whether the transaction ID already exists.
 *   Both checks run once per file, rather than once per transaction.
 *   Records that fail are moved to rejected with the reasons.
 * - Saves each file's results to the database:
 *   1. Create an ingestion_batch entry to record the file's processing result.
 *   2. Insert the accepted transactions linked to that batch.
 *   3. Write an audit log for the batch.
 *   All three steps use one database transaction. If any step fails,
 *   everything is rolled back so no partial data is saved.
 * - Logs processing results and closes the SFTP connection.
 *
 * FAILURES. Two kinds are kept apart:
 * - Validation outcomes: a file that cannot be read (wrong header, bad encoding, ...) or whose
 *   records are rejected. They are stored as the batch's result (Failed when nothing could be
 *   used) and the run CONTINUES with the next file.
 * - System failures: errors during SFTP, download, account lookup,
 *   database saving or other unexpected operations.
 *   If database saving fails, its transaction is rolled back automatically.
 *   A separate Failed batch and audit log are then saved to record the error.
 *   The run STOPS, but ends normally so SQS does not retry unnecessarily.
 *   Files that were not processed remain on SFTP for the next run or Admin re-trigger.
 *   If even the Failed batch cannot be saved, the error is thrown so SQS retries.
 *
 * FUTURE CHANGES:
 * 1. S3 staging:
 *    Upload raw CSV files to S3 for storage and traceability. Its object key becomes the
 *    batch's source_file, which is empty until then.
 *
 * 2. Checksum-based duplicate detection:
 *    Check ingestion_batch for previously successful file checksums
 *    to prevent the same transactions from being ingested twice.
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
const { applyExternalChecks } = require("./transaction-file/external-checks");
const { createAccountLookup } = require("./accounts");
const { findExistingTransactionIds } = require("./db/transactions");
const {
    saveIngestionBatch,
    buildBatchSummary,
    buildFailedSummary,
    safeFailureMessage,
} = require("./db/ingestion-batch");
const { logger: defaultLogger } = require("./logger");

const MAX_LOGGED_FILE_NAMES = 20;

/**
 * Dependencies are passed in so tests can replace the SFTP connection, the account lookup, the
 * database access, the clock and the batch saving. Without `lookupAccounts`, each run builds the
 * real one from ACCOUNT_LOOKUP_MODE.
 *
 * @param {{ getCredentials?: Function, connect?: Function,
 *           lookupAccounts?: (accountIds: string[]) => Promise<object>,
 *           findExistingIds?: (transactionIds: string[]) => Promise<Set<string>>,
 *           saveBatch?: Function,
 *           now?: () => Date, logger?: object }} deps
 */
function createProcessMessage({
    getCredentials = getSftpCredentials,
    connect = connectSftp,
    lookupAccounts,
    findExistingIds = findExistingTransactionIds,
    saveBatch = saveIngestionBatch,
    now = () => new Date(),
    logger = defaultLogger,
} = {}) {
    // Log what happened to one file. Counts only: no row contents, so no personal data.
    function logFileResult(file, result, saved) {
        const batch = { batchId: saved.batchId, batchStatus: saved.status };

        if (result.fileError) {
            logger.error("Transaction file could not be read", {
                fileName: file.name,
                checksum: result.checksum,
                failureKind: "invalid_file",
                reason: result.fileError.kind,
                cause: result.fileError.cause && result.fileError.cause.code,
                ...batch,
            });
            return;
        }

        logger.info("Transaction file validated", {
            fileName: file.name,
            checksum: result.checksum,
            recordsProcessed: result.recordsProcessed,
            recordsAccepted: result.accepted.length,
            recordsRejected: result.rejected.length,
            ...result.stats, // what the account and database checks did (counts only)
            ...batch,
        });
    }

    /**
     * @param {{ triggeredBy: 'EventDriven'|'Admin', requestedBy: string|null, requestId: string }} message
     */
    return async function processMessage(message) {
        logger.info("Ingestion run started", { triggeredBy: message.triggeredBy });

        const who = { triggeredBy: message.triggeredBy, requestedBy: message.requestedBy };
        const runStart = now();

        /**
         * Handles a system failure by:
         * 1. Logging the error without exposing sensitive details.
         * 2. Saving a separate Failed batch and audit log.
         *
         * The caller then stops processing further files.
         * If the Failed batch cannot be saved, throw the error so SQS retries.
         */
        async function recordFailure(err, { stage, startTime = runStart, checksum = null, fallback }) {
            logger.error("Ingestion stopped by a system failure", {
                failureKind: "system",
                stage,
                errorName: err && err.name,
                errorKind: err && err.kind, // set by our own errors (SftpError, AccountLookupError)
                errorCode: err && err.code, // e.g. a database SQLSTATE
            });

            try {
                // Save the failure separately from the original database transaction.
                const saved = await saveBatch({
                    summary: buildFailedSummary(safeFailureMessage(err, fallback)),
                    checksum,
                    ...who,
                    startTime,
                    endTime: now(),
                });

                logger.info("Failed batch recorded", { batchId: saved.batchId, stage });
            } catch (recordError) {
                // If the failure cannot be recorded, allow SQS to retry the message.
                logger.error("The failed batch could not be recorded", {
                    stage,
                    errorName: recordError && recordError.name,
                    errorCode: recordError && recordError.code,
                });

                throw recordError;
            }
        }

        /** Process one file. Returns true to go on to the next file, false after a system failure. */
        async function processFile(file, sftp, lookup) {
            const startTime = now();

            let content;
            try {
                content = await sftp.download(file);
            } catch (err) {
                // The file could not be fetched: an SFTP problem, not a problem with its content.
                await recordFailure(err, { stage: "download", startTime });
                return false;
            }

            let read;
            try {
                // Content problems come back in read.fileError. Only a bug makes this throw.
                read = readTransactionFile(content, { fileDate: file.fileDate, now: now() });
            } catch (err) {
                await recordFailure(err, { stage: "read", startTime });
                return false;
            }

            // Later steps: skip if the checksum was already ingested, then stage the raw file in S3.

            // An unreadable file has no records to check. Otherwise: one account lookup and one
            // database query for the whole file, never one per row.
            let result = read;
            if (!read.fileError) {
                try {
                    result = { ...read, ...(await applyExternalChecks(read, { lookupAccounts: lookup, findExistingIds })) };
                } catch (err) {
                    await recordFailure(err, {
                        stage: "checks",
                        startTime,
                        checksum: read.checksum,
                        fallback: "The file could not be checked because of a system error",
                    });
                    return false;
                }
            }

            try {
                // Save the validation result, accepted transactions and audit log together.
                // sourceFile (the S3 key) stays empty until S3 staging exists.
                const saved = await saveBatch({
                    summary: buildBatchSummary(result),
                    records: result.accepted,
                    checksum: result.checksum,
                    ...who,
                    startTime,
                    endTime: now(),
                });

                logFileResult(file, result, saved);

                return true; // rejected rows and unreadable files are results, not reasons to stop
            } catch (err) {
                // Database saving failed, so its transaction has been rolled back.
                // Record a separate Failed batch and stop processing further files.
                await recordFailure(err, {
                    stage: "save",
                    startTime,
                    checksum: read.checksum,
                    fallback: "The transactions could not be saved because of a system error",
                });
                return false;
            }
        }

        let sftp;
        try {
            let lookup;
            let files;
            try {
                // Settle the account lookup first: a configuration mistake (ACCOUNT_LOOKUP_MODE not set, a
                // missing or malformed fixture, missing client-service settings) then stops the run before any SFTP work.
                lookup = lookupAccounts || createAccountLookup({ logger });
                const credentials = await getCredentials();
                sftp = await connect(credentials);
                files = await sftp.listFiles(); // oldest first
            } catch (err) {
                // No file is known yet, so the Failed batch has no checksum.
                await recordFailure(err, { stage: "setup" });
                return;
            }

            logger.info("Transaction files found", { fileCount: files.length });

            for (let index = 0; index < files.length; index += 1) {
                const keepGoing = await processFile(files[index], sftp, lookup);

                if (!keepGoing) {
                    // A system failure stopped the run. Log the files that were not reached.
                    // They remain on SFTP for the next scheduled run or an Admin re-trigger.
                    const notProcessed = files.slice(index + 1);
                    if (notProcessed.length > 0) {
                        logger.warn("Run stopped after a system failure; later files were not processed", {
                            notProcessedCount: notProcessed.length,
                            notProcessedFiles: notProcessed.slice(0, MAX_LOGGED_FILE_NAMES).map((f) => f.name),
                        });
                    }
                    break;
                }
            }
        } finally {
            if (sftp) await sftp.close();
        }
    };
}

module.exports = { createProcessMessage, processMessage: createProcessMessage() };