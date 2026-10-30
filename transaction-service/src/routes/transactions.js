'use strict';
/**
 * Transaction lists, newest first by transaction date, with filters and pages:
 *   GET /api/admin/transactions                    all clients, for Admins
 *   GET /api/clients/:clientId/transactions        one client, for its assigned Agent, an Admin or an
 *                                                  internal service (the client snapshot)
 *   GET /api/accounts/:accountId/transactions      one account, for the Agent its client is
 *                                                  assigned to, or an Admin
 *   GET /api/clients/:clientId/transactions/summary  one client's totals and per-day sums, for the
 *                                                  Agent the client is assigned to, or an Admin
 * Checks the query string, runs parameterised SQL (never user text in the SQL), records a Read
 * audit entry in the same transaction because this is client data, and returns JSON shaped by
 * lib/mappers.js. The role check is applied where each route is registered.
 */
const { parseListQuery } = require('../lib/pagination');
const { AppError } = require('@crm/shared');
const { transactionItem, transactionDetail } = require('../lib/mappers');
const { createAccountCurrency } = require('../lib/account-currency');
const { createClientAccess } = require('../lib/client-access');
const { singaporeWindow, buildSummary } = require('../lib/summary');

const STATUSES = ['Completed', 'Pending', 'Failed'];
const TYPES = ['Deposit', 'Withdrawal'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_SUMMARY_DAYS = 30;
const MAX_SUMMARY_DAYS = 90;

const COLUMNS = 'transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id';

/**
 * @param {{ db: { query: Function, withTransaction: Function, writeAudit: Function },
 *           clientAccess?: { canViewClient: Function }, accountCurrency?: { lookup: Function },
 *           now?: () => Date }} deps  `now` is for tests
 */
function createTransactionRoutes({ db, clientAccess = createClientAccess(), accountCurrency = createAccountCurrency(), now = () => new Date() }) {
  /**
   * Runs one list query. `uuids` are the filters the caller may send; `fixed` pins a filter that
   * came from the path (the client), so it can never be overridden from the query string.
   * Records one Read audit entry for the whole read in the same snapshot.
   */
  async function runList(req, res, { uuids, fixed = {}, audit, withCurrency = false }) {
    const { page, pageSize, offset, filters: supplied, from, to } = parseListQuery(req.query, {
      enums: { status: STATUSES, transactionType: TYPES },
      uuids,
      dateRange: true,
    });
    const filters = { ...supplied, ...fixed };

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
        entityId: audit.entityId,
        agentId: audit.agentId,
        ...(audit.resource && { afterValue: { resource: audit.resource } }),
      });
      return { total: count.rows[0].count, rows: pageRows.rows };
    });

    let items = rows.map(transactionItem);
    if (withCurrency) {
      // One call to client-service for the page's accounts, after the read has finished. A page with no
      // currencies (client-service unavailable) is still returned, with currency null.
      const currencies = await accountCurrency.lookup(items.map((item) => item.accountId));
      items = items.map((item) => ({ ...item, currency: currencies.get(item.accountId) ?? null }));
    }
    res.json({ items, page, pageSize, totalItems: total });
  }

  /** All clients' transactions, for Admins. Each row also carries its account's currency. */
  async function list(req, res) {
    await runList(req, res, {
      uuids: ['clientId', 'accountId'],
      audit: { entityId: 'transactions:list', agentId: req.user.userId },
      withCurrency: true,
    });
  }

  /**
   * One client's transactions across all their accounts.
   * - An Agent must be the client's assigned Agent (checked with client-service before any read).
   * - An internal service (the interaction-service snapshot) has already checked that, so the
   *   check is skipped, and the read is audited under the service's client ID.
   * - An Admin may read any client; the read is audited under their own user ID.
   * The role gate is applied where the route is registered (Agent, Admin or service).
   */
  async function clientList(req, res) {
    const { clientId } = req.params;
    if (!UUID.test(clientId)) {
      throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [
        { field: 'clientId', issue: 'must be a UUID' },
      ]);
    }
    const id = clientId.toLowerCase();

    const isAdmin = req.user && (req.user.role === 'Admin' || req.user.isRootAdmin);
    if (req.user && !isAdmin && !(await clientAccess.canViewClient(req.user, id))) {
      throw new AppError('FORBIDDEN', 'You do not have access to this client');
    }

    await runList(req, res, {
      uuids: ['accountId'],
      fixed: { clientId: id },
      audit: { entityId: id, agentId: req.user ? req.user.userId : req.caller.clientId, resource: 'client-transactions' },
    });
  }

  /**
   * One account's transactions, for the Agent its client is assigned to, or an Admin (who may read any
   * account; the read is audited under their own user ID).
   *
   * The owning client is read from the account's own transactions, then checked with
   * client-service before any list is read. An account with no transactions has no owner to
   * check and no client data to show, so it returns an empty page and writes no audit entry.
   * Both the account and its owning client are pinned in the list query.
   */
  async function accountList(req, res) {
    const { accountId } = req.params;
    if (!UUID.test(accountId)) {
      throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [
        { field: 'accountId', issue: 'must be a UUID' },
      ]);
    }
    const id = accountId.toLowerCase();
    // Validates the filters now, so a bad filter is a 400 whether or not the account has rows.
    const { page, pageSize } = parseListQuery(req.query, {
      enums: { status: STATUSES, transactionType: TYPES },
      dateRange: true,
    });

    const { rows } = await db.query(
      'SELECT client_id FROM transaction WHERE account_id = $1 LIMIT 1',
      [id],
    );
    if (!rows[0]) {
      res.json({ items: [], page, pageSize, totalItems: 0 });
      return;
    }

    const ownerId = String(rows[0].client_id).toLowerCase();
    const isAdmin = req.user && (req.user.role === 'Admin' || req.user.isRootAdmin);
    if (!isAdmin && !(await clientAccess.canViewClient(req.user, ownerId))) {
      throw new AppError('FORBIDDEN', 'You do not have access to this account');
    }

    await runList(req, res, {
      uuids: [],
      fixed: { accountId: id, clientId: ownerId },
      audit: { entityId: id, agentId: req.user.userId, resource: 'account-transactions' },
    });
  }

  /**
   * One transaction, for the Agent its client is assigned to, or an Admin (who may read any transaction;
   * the read is audited under their own user ID). Every transaction belongs to a batch
   * (batch_id is NOT NULL), so the batch is joined with a plain JOIN.
   */
  async function detail(req, res) {
    const { transactionId } = req.params;
    if (!UUID.test(transactionId)) {
      throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [
        { field: 'transactionId', issue: 'must be a UUID' },
      ]);
    }

    const { rows } = await db.query(
      `SELECT t.transaction_id, t.client_id, t.account_id, t.transaction_type, t.amount, t.date, t.status,
              t.batch_id, t.created_at, b.source_file
       FROM transaction t
       JOIN ingestion_batch b ON b.batch_id = t.batch_id
       WHERE t.transaction_id = $1`,
      [transactionId],
    );
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Transaction not found');

    // Asked before anything is returned or audited. No database transaction is open during the call.
    const isAdmin = req.user && (req.user.role === 'Admin' || req.user.isRootAdmin);
    if (!isAdmin && !(await clientAccess.canViewClient(req.user, rows[0].client_id))) {
      throw new AppError('FORBIDDEN', 'You do not have access to this transaction');
    }

    // Viewing is logged. If the entry cannot be written, nothing is returned.
    await db.withTransaction((tx) =>
      db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: transactionId.toLowerCase(),
        agentId: req.user.userId,
        afterValue: { resource: 'transaction' },
      }),
    );
    res.json(transactionDetail(rows[0]));
  }


  /**
   * One client's money in and out over the last `days` Singapore days (default 30, at most 90),
   * for the Agent the client is assigned to, or an Admin. Only Completed transactions count, the same rule the
   * scoring service uses for net flow. `accountId` narrows it to one account.
   *
   * One aggregate query, grouped by Singapore day and type, so no raw transactions are returned.
   * Every day of the window is in the reply, with "0.00" where nothing happened. The read is
   * audited on the client in the same transaction.
   */
  async function summary(req, res) {
    const { clientId } = req.params;
    const problems = [];
    if (!UUID.test(clientId)) problems.push({ field: 'clientId', issue: 'must be a UUID' });
    for (const key of Object.keys(req.query || {})) {
      if (key !== 'days' && key !== 'accountId') problems.push({ field: key, issue: 'is not a supported filter' });
    }
    let days = DEFAULT_SUMMARY_DAYS;
    if (req.query.days !== undefined) {
      const value = req.query.days;
      if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > MAX_SUMMARY_DAYS) {
        problems.push({ field: 'days', issue: `must be a whole number from 1 to ${MAX_SUMMARY_DAYS}` });
      } else {
        days = Number(value);
      }
    }
    let accountId = null;
    if (req.query.accountId !== undefined) {
      if (typeof req.query.accountId !== 'string' || !UUID.test(req.query.accountId)) {
        problems.push({ field: 'accountId', issue: 'must be a UUID' });
      } else {
        accountId = req.query.accountId.toLowerCase();
      }
    }
    if (problems.length) throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', problems);

    const id = clientId.toLowerCase();
    const isAdmin = req.user.role === 'Admin' || req.user.isRootAdmin;
    if (!isAdmin && !(await clientAccess.canViewClient(req.user, id))) {
      throw new AppError('FORBIDDEN', 'You do not have access to this client');
    }

    const window = singaporeWindow(now(), days);
    const params = [id, window.from, window.to];
    if (accountId) params.push(accountId);
    const rows = await db.withTransaction(async (tx) => {
      const result = await tx.query(
        `SELECT to_char(date AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS day, transaction_type, sum(amount)::text AS total
         FROM transaction
         WHERE client_id = $1 AND status = 'Completed' AND date >= $2 AND date <= $3${accountId ? ' AND account_id = $4' : ''}
         GROUP BY 1, 2`,
        params,
      );
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: id,
        agentId: req.user.userId,
        afterValue: { resource: 'client-transactions-summary' },
      });
      return result.rows;
    });

    res.json({
      days,
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      ...buildSummary(rows, window.dates),
    });
  }

  return { list, detail, clientList, accountList, summary };
}

module.exports = { createTransactionRoutes, STATUSES, TYPES };
