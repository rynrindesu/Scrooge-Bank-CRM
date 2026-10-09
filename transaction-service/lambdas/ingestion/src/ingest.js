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
 * - Logs processing results and closes the SFTP connection.
 * - Account lookup and database failures are passed to the caller,
 *   allowing SQS to retry the message.
 *
 * FUTURE CHANGES:
 * 1. S3 staging:
 *    Upload raw CSV files to S3 for storage and traceability.
 *
 * 2. Checksum-based duplicate detection:
 *    Check ingestion_batch for previously successful file checksums
 *    to prevent the same transactions from being ingested twice.
 *
 * 3. Aurora persistence:
 *    Insert valid transactions into the database.
 *    Use toTransactionFields(record) to remove rowNumber before insertion,
 *    since rowNumber is only used internally for tracking CSV rows.
 *
 * 4. Ingestion batch and audit logging:
 *    Record processing status, accepted/rejected counts, failures,
 *    and audit information for tracking and troubleshooting.
 *
 * 5. Final error handling:
 *    Record permanent file failures as Failed ingestion batches.
 *    Handle temporary SFTP/database/account-lookup failures appropriately
 *    so SQS retries when needed without duplicating successful transactions.
 *    (For now, an unavailable account lookup or database is rethrown.)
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
const { logger: defaultLogger } = require("./logger");

/**
 * Dependencies are passed in so tests can replace the SFTP connection, the account lookup, the
 * database query and the clock. Without `lookupAccounts`, each run builds the real one from
 * ACCOUNT_LOOKUP_MODE.
 * @param {{ getCredentials?: Function, connect?: Function,
 *           lookupAccounts?: (accountIds: string[]) => Promise<object>,
 *           findExistingIds?: (transactionIds: string[]) => Promise<Set<string>>,
 *           now?: () => Date, logger?: object }} deps
 */
function createProcessMessage({
    getCredentials = getSftpCredentials,
    connect = connectSftp,
    lookupAccounts,
    findExistingIds = findExistingTransactionIds,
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
            ...result.stats, // what the account and database checks did (counts only)
        });
    }

    /**
     * @param {{ triggeredBy: 'EventDriven'|'Admin', requestedBy: string|null, requestId: string }} message
     */
    return async function processMessage(message) {
        logger.info("Ingestion run started", { triggeredBy: message.triggeredBy });

        // Settle the account lookup first: a configuration mistake (ACCOUNT_LOOKUP_MODE not set, a
        // missing or malformed fixture, missing client-service settings) then fails the run before any SFTP work.
        const lookup = lookupAccounts || createAccountLookup({ logger });

        const credentials = await getCredentials();
        const sftp = await connect(credentials);
        try {
            const files = await sftp.listFiles(); // oldest first
            logger.info("Transaction files found", { fileCount: files.length });

            for (const file of files) {
                const content = await sftp.download(file);
                // Later steps: skip if the checksum was already ingested, then stage the raw file in S3.
                const read = readTransactionFile(content, { fileDate: file.fileDate, now: now() });
                // An unreadable file has no records to check. Otherwise: one account lookup and one
                // database query for the whole file, never one per row.
                const result = read.fileError
                    ? read
                    : { ...read, ...(await applyExternalChecks(read, { lookupAccounts: lookup, findExistingIds })) };
                logFileResult(file, result);
                // Later steps: write the accepted records, the batch and the audit entry in one transaction.
            }
        } finally {
            await sftp.close();
        }
    };
}

module.exports = { createProcessMessage, processMessage: createProcessMessage() };
