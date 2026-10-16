'use strict';
/**
 * Turns a database row into the JSON the API returns.
 * The database uses names like start_time and Date objects; the API uses names like startTime
 * and ISO date strings. Only the fields written here are ever sent out.
 */

/** ISO 8601 UTC with a trailing Z, whatever the driver returned. Null stays null. */
function iso(value) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

/** One ingestion_batch row as the list shows it: no rejection details, which can be long. */
function batchSummary(row) {
  return {
    batchId: row.batch_id,
    sourceFile: row.source_file ?? null,
    startTime: iso(row.start_time),
    endTime: iso(row.end_time),
    status: row.status,
    recordsProcessed: row.records_processed,
    recordsAccepted: row.records_accepted,
    recordsRejected: row.records_rejected,
    triggeredBy: row.triggered_by,
    errorMessage: row.error_message ?? null,
  };
}

/** The same batch with its checksum and the per-record rejection reasons. */
function batchDetail(row) {
  let details = row.rejection_details;
  if (typeof details === 'string') {
    try {
      details = JSON.parse(details);
    } catch {
      details = [];
    }
  }
  return {
    ...batchSummary(row),
    checksum: row.checksum ?? null,
    rejectionDetails: Array.isArray(details) ? details : [],
  };
}

/**
 * One transaction row. `amount` stays the decimal string the database returns (money is never a
 * float).
 */
function transactionItem(row) {
  return {
    transactionId: row.transaction_id,
    clientId: row.client_id,
    accountId: row.account_id,
    transactionType: row.transaction_type,
    amount: String(row.amount),
    date: iso(row.date),
    status: row.status,
    batchId: row.batch_id ?? null,
  };
}

/**
 * One transaction plus its ingestion source.
 *
 * `sourceFile` is expected to be present for any normally ingested transaction, because a batch
 * that saved transactions was written after its raw file reached S3. The database column
 * (`ingestion_batch.source_file`) is nullable, though, since batches that failed before the upload
 * have no file, so a null is passed through as null rather than assumed away.
 *
 * `ingestedAt` is when the row was saved.
 */
function transactionDetail(row) {
  return {
    ...transactionItem(row),
    sourceFile: row.source_file ?? null,
    ingestedAt: iso(row.created_at),
  };
}

/**
 * One audit_log row. `timestamp` is already ISO 8601 UTC with microseconds (the query formats it,
 * so the cursor can use it exactly). The before and after values are the stored text.
 */
function auditEntry(row) {
  return {
    logId: row.log_id,
    action: row.crud_action,
    timestamp: row.timestamp,
    actorId: row.agent_id,
    targetId: row.entity_id,
    attributeName: row.attribute_name ?? null,
    beforeValue: row.before_value ?? null,
    afterValue: row.after_value ?? null,
  };
}

module.exports = { iso, batchSummary, batchDetail, transactionItem, transactionDetail, auditEntry };
