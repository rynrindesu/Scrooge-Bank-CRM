"use strict";


/**
 * Coordinates the transaction ingestion workflow initiated by an SQS message.
 *
 * Called by handler.js after message validation. This module connects to the
 * SFTP server, processes transaction CSV files from oldest to newest, and
 * coordinates validation, S3 storage, database persistence, and error handling.
 *
 * FILE PROCESSING
 * 1. Download the CSV and calculate its SHA-256 checksum.
 * 2. Check whether the same file was previously ingested. Skip files with a
 *    matching Successful or PartiallySuccessful batch.
 * 3. Upload the original CSV bytes to S3 before parsing or validation.
 * 4. Parse and validate the CSV, then check account ownership and existing
 *    transaction IDs. Invalid or duplicate records are rejected.
 * 5. Save the ingestion batch, accepted transactions, and audit log together
 *    in one database transaction. The batch also records the checksum,
 *    S3 object key, processing status, and rejection details.
 *
 * PROCESSING RESULTS
 * - Successful: All records are accepted.
 * - PartiallySuccessful: Some records are accepted and others rejected.
 * - Failed: The file cannot be processed or no records are accepted.
 *
 * Rejected records do not stop the run. Files with a matching Successful or
 * PartiallySuccessful batch are skipped on subsequent runs, including Admin
 * re-triggers. Failed batches remain eligible for reprocessing. A corrected
 * file with different contents produces a new checksum and can be processed.
 *
 * ERROR HANDLING
 * - File validation failures are recorded in the batch, and processing
 *   continues with the next file.
 * - System failures (SFTP, S3, account lookup, database, etc.) stop the run.
 *   A separate Failed batch and audit log are saved to record the error.
 * - Database writes are atomic per file: if saving fails, the batch,
 *   transactions, and audit log are rolled back together.
 * - If the failure itself cannot be recorded, the error is propagated so
 *   SQS can retry the message.
 *
 * DEPLOYMENT
 * AWS deployment requires the appropriate Lambda networking, IAM permissions,
 * environment variables, and access to SFTP, S3, Secrets Manager, and Aurora.
 * SFTP server identity verification must also be reviewed before deployment.
 */

const { getSftpCredentials, connectSftp } = require("./sftp");
const { readTransactionFile } = require("./transaction-file");
const { applyExternalChecks } = require("./transaction-file/external-checks");
const { sha256Hex } = require("./transaction-file/checksum");
const { fileDateFromName } = require("./sftp/files");
const { createAccountLookup } = require("./accounts");
const { createRawFileStore } = require("./storage/s3");
const { findExistingTransactionIds } = require("./db/transactions");
const {
    saveIngestionBatch,
    findIngestedBatch,
    buildBatchSummary,
    buildFailedSummary,
    buildUnsupportedFileSummary,
    findFailedBatchByMessage,
    databaseFailureMessage,
    safeFailureMessage,
} = require("./db/ingestion-batch");
const { logger: defaultLogger } = require("./logger");

const MAX_LOGGED_FILE_NAMES = 20;

// At most this many new unsupported files are recorded in one run, so a folder full of stray files cannot
// flood the batch history. The rest are recorded by later runs.
const MAX_UNSUPPORTED_PER_RUN = 50;

/**
 * Dependencies are passed in so tests can replace the SFTP connection, the account lookup, the
 * database access, the clock, the batch saving, the checksum lookup and the S3 storage.
 * Without `lookupAccounts`, each run builds the real one from ACCOUNT_LOOKUP_MODE; without
 * `rawStore`, it builds the real S3 store from RAW_BUCKET (and S3_ENDPOINT for local MinIO).
 *
 * @param {{ getCredentials?: Function, connect?: Function,
 *           lookupAccounts?: (accountIds: string[]) => Promise<object>,
 *           findExistingIds?: (transactionIds: string[]) => Promise<Set<string>>,
 *           findBatchByChecksum?: (checksum: string) => Promise<{ batchId: string }|null>,
 *           findBatchByMessage?: (message: string) => Promise<{ batchId: string }|null>,
 *           rawStore?: { putRawFile: (file: { fileName: string, content: Buffer }) => Promise<{ key: string }> },
 *           saveBatch?: Function,
 *           now?: () => Date, logger?: object }} deps
 */
function createProcessMessage({
    getCredentials = getSftpCredentials,
    connect = connectSftp,
    lookupAccounts,
    findExistingIds = findExistingTransactionIds,
    findBatchByChecksum = findIngestedBatch,
    findBatchByMessage = findFailedBatchByMessage,
    rawStore,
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
         * 2. Saving a separate Failed batch and audit log. When the raw file is already in S3,
         *    its key is kept as the batch's source_file.
         *
         * The caller then stops processing further files.
         * If the Failed batch cannot be saved, throw the error so SQS retries.
         */
        async function recordFailure(err, { stage, startTime = runStart, checksum = null, sourceFile = null, fallback }) {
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
                    sourceFile,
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

        /**
         * Records each file in /outbound/ that is not a transaction file (wrong name or format) as a Failed batch,
         * once: a file recorded by an earlier run is recognised by its message and skipped. Nothing is downloaded.
         *
         * This never stops the run and never throws. An unsupported file is not a system failure, and it must not
         * keep the supported files from being ingested or make SQS retry the message.
         */
        async function recordUnsupportedFiles(sftp) {
            let unsupported;
            try {
                unsupported = await sftp.listUnsupportedFiles();
            } catch (err) {
                logger.warn("Unsupported files could not be listed", {
                    errorName: err && err.name,
                    errorKind: err && err.kind,
                });
                return;
            }
            if (unsupported.length === 0) return;

            let recorded = 0;
            let deferred = 0;
            for (const file of unsupported) {
                const summary = buildUnsupportedFileSummary(file.name);
                try {
                    if (await findBatchByMessage(summary.errorMessage)) continue; // recorded by an earlier run
                    if (recorded >= MAX_UNSUPPORTED_PER_RUN) {
                        deferred += 1;
                        continue;
                    }
                    const at = now();
                    const saved = await saveBatch({
                        summary,
                        checksum: null,
                        sourceFile: null,
                        ...who,
                        startTime: at,
                        endTime: at,
                    });
                    recorded += 1;
                    logger.warn("Unsupported file recorded", { batchId: saved.batchId, reason: summary.errorMessage });
                } catch (err) {
                    logger.warn("An unsupported file could not be recorded", {
                        errorName: err && err.name,
                        errorCode: err && err.code,
                    });
                }
            }
            if (deferred > 0) logger.warn("More unsupported files than one run records", { deferredCount: deferred });
        }

        /** Process one file. Returns true to go on to the next file, false after a system failure. */
        async function processFile(file, sftp, lookup, store) {
            // The SFTP listing only returns valid transactions_YYYYMMDD.csv names, so this does not happen. If a
            // name without a real date ever got here, ignore it as the listing would: it is not a system failure.
            if (!fileDateFromName(file.name)) {
                logger.warn("Ignoring a file whose name is not a valid transaction file name");
                return true;
            }

            const startTime = now();

            let content;
            try {
                content = await sftp.download(file);
            } catch (err) {
                // The file could not be fetched: an SFTP problem, not a problem with its content.
                await recordFailure(err, { stage: "download", startTime });
                return false;
            }

            // The checksum of the exact bytes received, before anything else is done with the file.
            const checksum = sha256Hex(content);

            // Skip a file that an earlier Successful or PartiallySuccessful batch already ingested. A failed lookup is a system
            // failure: it must not be taken to mean "not ingested yet".
            let alreadyIngested;
            try {
                alreadyIngested = await findBatchByChecksum(checksum);
            } catch (err) {
                await recordFailure(err, {
                    stage: "checksum",
                    startTime,
                    checksum,
                    fallback: databaseFailureMessage(
                        err,
                        "checking whether the file was already ingested",
                        "The file could not be checked against earlier batches because of a system error",
                    ),
                });
                return false;
            }
            if (alreadyIngested) {
                // Nothing is uploaded, parsed or saved, and no batch or audit entry is created.
                logger.info("File already ingested; skipped", {
                    fileName: file.name,
                    checksum,
                    ingestedByBatchId: alreadyIngested.batchId,
                });
                return true;
            }

            // Stage the original bytes in S3 BEFORE parsing. If this fails, nothing is parsed or saved.
            let sourceFile;
            try {
                ({ key: sourceFile } = await store.putRawFile({ fileName: file.name, content }));
            } catch (err) {
                await recordFailure(err, {
                    stage: "upload",
                    startTime,
                    checksum,
                    fallback: "The raw file could not be uploaded to S3",
                });
                return false;
            }

            let read;
            try {
                // Content problems come back in read.fileError. Only a bug makes this throw.
                read = readTransactionFile(content, { fileDate: file.fileDate, now: now() });
            } catch (err) {
                await recordFailure(err, { stage: "read", startTime, checksum, sourceFile });
                return false;
            }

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
                        checksum,
                        sourceFile,
                        fallback: databaseFailureMessage(
                            err,
                            "checking the file's transactions",
                            "The file could not be checked because of a system error",
                        ),
                    });
                    return false;
                }
            }

            try {
                // Save the validation result, accepted transactions and audit log together.
                // sourceFile is the S3 key of the raw file uploaded above.
                const saved = await saveBatch({
                    summary: buildBatchSummary(result),
                    records: result.accepted,
                    checksum,
                    sourceFile,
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
                    checksum,
                    sourceFile,
                    fallback: databaseFailureMessage(
                        err,
                        "saving the transactions",
                        "The transactions could not be saved because of a system error",
                    ),
                });
                return false;
            }
        }

        let sftp;
        try {
            let lookup;
            let store;
            let files;
            try {
                // Settle the account lookup and the S3 store first: a configuration mistake (ACCOUNT_LOOKUP_MODE
                // not set, a missing or malformed fixture, missing client-service settings, RAW_BUCKET not set)
                // then stops the run before any SFTP work.
                lookup = lookupAccounts || createAccountLookup({ logger });
                store = rawStore || createRawFileStore({ logger });
                const credentials = await getCredentials();
                sftp = await connect(credentials);
                files = await sftp.listFiles(); // oldest first
            } catch (err) {
                // No file is known yet, so the Failed batch has no checksum.
                await recordFailure(err, { stage: "setup" });
                return;
            }

            logger.info("Transaction files found", { fileCount: files.length });

            // Before the supported files, so an unsupported file is on record even if a system failure stops the run.
            await recordUnsupportedFiles(sftp);

            for (let index = 0; index < files.length; index += 1) {
                const keepGoing = await processFile(files[index], sftp, lookup, store);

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