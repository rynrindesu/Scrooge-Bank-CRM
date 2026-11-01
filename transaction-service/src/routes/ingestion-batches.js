'use strict';
/**
 * Ingestion batch history: the two read-only handlers behind
 *   GET /api/admin/ingestion-batches            (list, newest first, filters, pages)
 *   GET /api/admin/ingestion-batches/{batchId}  (one batch with its rejection details)
 * One batch is one ingested transaction file. Each handler checks its input, runs a query
 * with parameters (never user text in the SQL), writes a Read audit entry, and returns JSON shaped
 * by lib/mappers.js.
 */
const { AppError } = require('@crm/shared');
const { parseListQuery } = require('../lib/pagination');
const { batchSummary, batchDetail } = require('../lib/mappers');

const STATUSES = ['Successful', 'PartiallySuccessful', 'Failed'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
 * @param {{ db: { withTransaction: Function, writeAudit: Function } }} deps
 */
function createIngestionBatchRoutes({ db }) {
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

  return { list, detail };
}

module.exports = { createIngestionBatchRoutes, STATUSES };
