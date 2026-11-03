'use strict';
/**
 * Ingestion batch history: the read-only handlers behind
 *   GET /api/admin/ingestion-batches            (list, newest first, filters, pages)
 *   GET /api/admin/ingestion-batches/{batchId}  (one batch with its rejection details)
 *   GET /api/transactions/ingest/status?since=  (the Admin batches since a run was requested, for following that run)
 * One batch is one ingested transaction file. Each handler checks its input, runs a query
 * with parameters (never user text in the SQL), and returns JSON shaped by lib/mappers.js. The list and
 * the detail write a Read audit entry; the run status does not (see runStatus).
 */
const { AppError } = require('@crm/shared');
const { parseListQuery } = require('../lib/pagination');
const { batchSummary, batchDetail } = require('../lib/mappers');

const STATUSES = ['Successful', 'PartiallySuccessful', 'Failed'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The run status only answers "did the run I just asked for save anything yet": a recent window, Admin runs, a few rows.
const RUN_LOOKBACK_MS = 15 * 60 * 1000;
const RUN_BATCH_LIMIT = 100;
const SINCE_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

// Keep list responses lightweight by excluding potentially large rejection
// details. Fetch rejection details and checksum only for individual batches.
const SUMMARY_COLUMNS = `batch_id, source_file, start_time, end_time, status, records_processed,
  records_accepted, records_rejected, triggered_by, error_message`;
const DETAIL_COLUMNS = `${SUMMARY_COLUMNS}, rejection_details, checksum`;

/**
 * Ingestion batch history (Admin only; the role check is applied where the routes are registered).
 * One batch is one ingested transaction file. The handlers only read the history, and each read is
 * recorded in the audit log (who looked) in the same transaction.
 *
 * @param {{ db: { query: Function, withTransaction: Function, writeAudit: Function }, now?: () => Date }} deps  `now` is for tests
 */
function createIngestionBatchRoutes({ db, now = () => new Date() }) {
  // Retrieves ingestion batch history with optional status and date filters.
  // Returns paginated results ordered from newest to oldest, along with
  // the total number of matching batches for frontend pagination.
  async function list(req, res) {
    const { page, pageSize, offset, filters, from, to } = parseListQuery(req.query, {
      enums: { status: STATUSES },
      dateRange: true,
    });

    // Build parameterized WHERE clauses to support optional filters
    // without inserting user-supplied values directly into SQL.
    const params = [];
    const where = [];
    const add = (clause, value) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (filters.status) add('status = ?', filters.status);
    if (from) add('start_time >= ?', from);
    if (to) add('start_time <= ?', to);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    // Run the count and paginated SELECT in one consistent database snapshot,
    // preventing concurrent ingestion updates from causing mismatched results.
    const { total, rows } = await db.withTransaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');

      // Return newest batches first, using batch_id as a tie-breaker
      // for deterministic ordering. LIMIT/OFFSET handles pagination.
      const count = await tx.query(`SELECT count(*)::integer AS count FROM ingestion_batch ${whereSql}`, params);
      const page_ = await tx.query(
        `SELECT ${SUMMARY_COLUMNS} FROM ingestion_batch ${whereSql}
         ORDER BY start_time DESC, batch_id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset],
      );

      // Reading the history is recorded: who looked, in the same transaction as the read.
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'ingestion-batches:list',
        agentId: req.user.userId,
      });
      return { total: count.rows[0].count, rows: page_.rows };
    });

    // Convert database rows into the public API format and include
    // pagination metadata for the frontend.
    res.json({ items: rows.map(batchSummary), page, pageSize, totalItems: total });
  }

  // Retrieves a single ingestion batch by its UUID.
  // Validates the batch ID and returns full batch details, including
  // the file checksum and rejection reasons. Returns 404 if not found.
  async function detail(req, res) {
    const { batchId } = req.params;

    // Reject malformed batch IDs before querying the database.
    if (!UUID.test(batchId)) {
      throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [
        { field: 'batchId', issue: 'must be a UUID' },
      ]);
    }

    // The read and its audit entry commit together. A batch that does not exist is not audited.
    const row = await db.withTransaction(async (tx) => {
      const { rows } = await tx.query(`SELECT ${DETAIL_COLUMNS} FROM ingestion_batch WHERE batch_id = $1`, [batchId]);
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Ingestion batch not found');
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: batchId,
        agentId: req.user.userId,
        afterValue: { resource: 'ingestion-batch' },
      });
      return rows[0];
    });
    res.json(batchDetail(row));
  }

  // Follows a run the Admin has just asked for. The Ingestion Runs window checks this every few seconds until the run's
  // batches appear, so it is not audited: the run was audited when it was requested, and these checks are not the Admin
  // looking at the history (the list and the detail are, and they stay audited). It cannot be used to read the history
  // without an entry: `since` must be within the last 15 minutes, only Admin-run batches are returned, and at most 100.
  async function runStatus(req, res) {
    const { since } = req.query;
    const bad = (issue) => new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field: 'since', issue }]);
    if (typeof since !== 'string' || !SINCE_FORMAT.test(since)) throw bad('must be an ISO 8601 UTC timestamp');
    const sinceDate = new Date(since);
    // A date that does not exist (Feb 30) rolls over when parsed, so check that it reads back the same.
    if (Number.isNaN(sinceDate.getTime()) || sinceDate.toISOString().slice(0, 19) !== since.slice(0, 19)) {
      throw bad('must be an ISO 8601 UTC timestamp');
    }
    if (sinceDate.getTime() < now().getTime() - RUN_LOOKBACK_MS) throw bad('must be within the last 15 minutes');

    const { rows } = await db.query(
      `SELECT ${SUMMARY_COLUMNS} FROM ingestion_batch
       WHERE start_time >= $1 AND triggered_by = 'Admin'
       ORDER BY start_time DESC, batch_id DESC
       LIMIT ${RUN_BATCH_LIMIT}`,
      [sinceDate],
    );
    res.json({ items: rows.map(batchSummary) });
  }

  return { list, detail, runStatus };
}

module.exports = { createIngestionBatchRoutes, STATUSES };
