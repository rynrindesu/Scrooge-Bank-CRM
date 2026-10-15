'use strict';
/**
 * Transactions across all clients, for Admins: the handler behind
 *   GET /api/admin/transactions   (newest first by transaction date, filters, pages)
 * Checks the query string, runs parameterised SQL (never user text in the SQL), records a Read
 * audit entry in the same transaction because this is client data, and returns JSON shaped by
 * lib/mappers.js. The Admin-only role check is applied where the route is registered.
 */
const { parseListQuery } = require('../lib/pagination');
const { transactionItem } = require('../lib/mappers');

const STATUSES = ['Completed', 'Pending', 'Failed'];
const TYPES = ['Deposit', 'Withdrawal'];

const COLUMNS = 'transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id';

/**
 * @param {{ db: { withTransaction: Function, writeAudit: Function } }} deps
 */
function createTransactionRoutes({ db }) {
  async function list(req, res) {
    const { page, pageSize, offset, filters, from, to } = parseListQuery(req.query, {
      enums: { status: STATUSES, transactionType: TYPES },
      uuids: ['clientId', 'accountId'],
      dateRange: true,
    });

    // Optional filters become $1, $2, ... so no supplied value is ever part of the SQL text.
    const params = [];
    const where = [];
    const add = (clause, value) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (filters.status) add('status = ?', filters.status);
    if (filters.transactionType) add('transaction_type = ?', filters.transactionType);
    if (filters.clientId) add('client_id = ?', filters.clientId);
    if (filters.accountId) add('account_id = ?', filters.accountId);
    if (from) add('date >= ?', from);
    if (to) add('date <= ?', to);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    // One snapshot, so the count and the page agree while ingestion is writing.
    const { total, rows } = await db.withTransaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const count = await tx.query(`SELECT count(*)::integer AS count FROM transaction ${whereSql}`, params);
      const pageRows = await tx.query(
        `SELECT ${COLUMNS} FROM transaction ${whereSql}
         ORDER BY date DESC, transaction_id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset],
      );
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'transactions:list',
        agentId: req.user.userId,
      });
      return { total: count.rows[0].count, rows: pageRows.rows };
    });

    res.json({ items: rows.map(transactionItem), page, pageSize, totalItems: total });
  }

  return { list };
}

module.exports = { createTransactionRoutes, STATUSES, TYPES };
