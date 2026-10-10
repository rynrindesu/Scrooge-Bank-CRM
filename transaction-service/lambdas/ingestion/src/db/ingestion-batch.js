"use strict";

/**
 * Saves the results of each transaction file to the database.
 *
 * Flow:
 * 1. Create an IngestionBatch to track the file's processing result.
 * 2. Insert the accepted transactions linked to that batch.
 * 3. Write an audit log for the batch.
 *
 * All three steps run inside one database transaction. If any step fails,
 * everything is rolled back so no partial data is saved.
 *
 * Failed batches are also saved with an audit log. If the original save
 * fails, the caller records the Failed batch in a separate transaction.
 *
 * All queries inside withTransaction() must use tx.query because the
 * connection pool has only one connection (DB_POOL_MAX=1).
 *
 * Table names use the schema configured through DB_SCHEMA.
 *
 * It also holds the one read the ingestion run makes against this table: whether a file's checksum
 * already belongs to an earlier Successful or PartiallySuccessful batch (findIngestedBatch), so the file can be skipped.
 */
const { withTransaction: sharedWithTransaction, query: sharedQuery } = require("@crm/shared/db");
const { writeAudit: sharedWriteAudit } = require("@crm/shared/audit");
const { toTransactionFields } = require("../transaction-file/validate");
const { SftpError, InvalidFileError, AccountLookupError, StorageError } = require("../errors");

const SYSTEM_AGENT = "system:ingestion";

// A file is skipped when its checksum belongs to a batch with one of these statuses: it has been ingested.
//  - Successful:          every record was saved.
//  - PartiallySuccessful: the valid records were saved and the rest were rejected, with their reasons stored. Reading the same
//                         file again could only reject what was saved ("already exists") and re-reject the rest.
// A Failed batch does NOT qualify: nothing from that file was saved, so it is read again on the next run.
// A corrected file has different bytes, hence a different checksum, so it is processed as new.
const SKIP_STATUSES = ["Successful", "PartiallySuccessful"];

// Find an existing batch with the same checksum and a skippable status.
// The checksum column is indexed for efficient lookup.
const FIND_INGESTED_BATCH = `
    SELECT batch_id FROM ingestion_batch
    WHERE checksum = $1 AND status = ANY($2::text[])
    LIMIT 1`;

// Insert a batch summary and return its ID for linking transactions.
const INSERT_BATCH = `
    INSERT INTO ingestion_batch
        (source_file, start_time, end_time, status, records_processed, records_accepted, records_rejected,
         rejection_details, error_message, triggered_by, checksum)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
    RETURNING batch_id`;

// Insert all accepted transactions in one query using arrays of column values.
const INSERT_TRANSACTIONS = `
    INSERT INTO transaction
        (transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
    SELECT t.transaction_id, t.client_id, t.account_id, t.transaction_type, t.amount, t.date, t.status, $8::uuid
    FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::numeric[], $6::timestamptz[], $7::text[])
        AS t(transaction_id, client_id, account_id, transaction_type, amount, date, status)`;

/**
 * Determines the batch status and record counts after file validation.
 *
 * - Successful: No rejected records.
 * - PartiallySuccessful: Some records accepted and some rejected.
 * - Failed: The file is invalid or all records were rejected.
 *
 * An empty file with a valid header is considered Successful.
 */
function buildBatchSummary({ fileError, accepted, rejected }) {
    if (fileError) {
        // File-level errors have no individual row rejection details.
        return buildFailedSummary(fileError.message);
    }
    const processed = accepted.length + rejected.length;
    const summary = {
        recordsProcessed: processed,
        recordsAccepted: accepted.length,
        recordsRejected: rejected.length,
        rejectionDetails: rejected,
        errorMessage: null,
    };
    if (processed > 0 && accepted.length === 0) return { ...summary, status: "Failed" };
    return { ...summary, status: rejected.length === 0 ? "Successful" : "PartiallySuccessful" };
}

/**
 * Creates a Failed batch summary when processing cannot be completed.
 * No transactions are recorded, and the failure reason is stored.
 */
function buildFailedSummary(errorMessage) {
    return {
        status: "Failed",
        recordsProcessed: 0,
        recordsAccepted: 0,
        recordsRejected: 0,
        rejectionDetails: [],
        errorMessage,
    };
}

/**
 * Returns a safe error message to store in the database.
 * Known application errors use their own messages; unexpected errors
 * use a generic message to avoid exposing sensitive information.
 */
function safeFailureMessage(err, fallback = "An unexpected error occurred while processing the file") {
    const isOurs =
        err instanceof SftpError ||
        err instanceof AccountLookupError ||
        err instanceof InvalidFileError ||
        err instanceof StorageError;
    return isOurs && typeof err.message === "string" && err.message !== "" ? err.message : fallback;
}

/**
 * Saves a file's batch summary, accepted transactions and audit log
 * in a single database transaction.
 *
 * The batch is inserted first because transactions reference its batch_id.
 * If any insert or audit operation fails, all changes are rolled back.
 *
 * @param {{ summary: object, records?: object[], sourceFile?: string|null, checksum?: string|null,
 *           triggeredBy: 'EventDriven'|'Admin', requestedBy?: string|null,
 *           startTime: Date, endTime: Date }} batch
 * @param {{ withTransaction?: Function, writeAudit?: Function }} [deps] Optional test dependencies.
 * @returns {Promise<{ batchId: string, status: string }>}
 */
async function saveIngestionBatch(
    { summary, records = [], sourceFile = null, checksum = null, triggeredBy, requestedBy = null, startTime, endTime },
    { withTransaction = sharedWithTransaction, writeAudit = sharedWriteAudit } = {},
) {
    return withTransaction(async (tx) => {
        // Create the batch first so transactions can reference its batch_id.
        const { rows } = await tx.query(INSERT_BATCH, [
            sourceFile,
            startTime,
            endTime,
            summary.status,
            summary.recordsProcessed,
            summary.recordsAccepted,
            summary.recordsRejected,
            JSON.stringify(summary.rejectionDetails),
            summary.errorMessage,
            triggeredBy,
            checksum,
        ]);
        const batchId = rows[0].batch_id;

        if (records.length > 0) {
            // Convert accepted records into database fields, excluding rowNumber.
            const fields = records.map(toTransactionFields);
            const column = (name) => fields.map((record) => record[name]);
            await tx.query(INSERT_TRANSACTIONS, [
                column("transactionId"),
                column("clientId"),
                column("accountId"),
                column("transactionType"),
                column("amount"), // Keep amounts as decimal strings to preserve precision.
                column("date"),
                column("status"),
                batchId,
            ]);
        }

        await writeAudit(tx, {
            crudAction: "Create",
            entityId: batchId,
            afterValue: {
                sourceFile,
                status: summary.status,
                recordsAccepted: summary.recordsAccepted,
                recordsRejected: summary.recordsRejected,
            },
            agentId: requestedBy || SYSTEM_AGENT,
        });

        return { batchId, status: summary.status };
    });
}

/**
 * Checks whether a file has already been ingested by looking for a batch
 * with the same checksum and a Successful or PartiallySuccessful status.
 *
 * Returns the existing batch if found, allowing the caller to skip
 * reprocessing the file. Failed batches do not qualify and can be retried.
 * Database errors are propagated rather than treated as no match.
 * 
 * @param {string} checksum SHA-256 checksum of the file
 * @param {{ query?: Function }} [deps] Optional query dependency for testing
 * @returns {Promise<{ batchId: string }|null>}
 */
async function findIngestedBatch(checksum, { query = sharedQuery } = {}) {
    const { rows } = await query(FIND_INGESTED_BATCH, [checksum, SKIP_STATUSES]);
    return rows.length > 0 ? { batchId: rows[0].batch_id } : null;
}

module.exports = {
    buildBatchSummary,
    buildFailedSummary,
    safeFailureMessage,
    saveIngestionBatch,
    findIngestedBatch,
    SKIP_STATUSES,
    SYSTEM_AGENT,
};