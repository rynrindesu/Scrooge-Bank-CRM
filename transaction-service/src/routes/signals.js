'use strict';
/**
 * POST /api/transactions/signals (Feature 4): pooled transaction signals for the churn-scoring Lambda.
 * Internal, scoring service token only (the role gate is applied where the route is registered).
 *
 * Body: { windowDays, clients: [{ clientId, accountIds }] }, at most 100 clients.
 * Returns { items: [{ clientId, lastTransactionDate, recentCount, previousCount, recentNetFlow,
 *   previousNetFlow, recentFailedCount }] }, one item for every client asked about.
 *
 * "recent" is the last windowDays up to now; "previous" is the windowDays before that. A client's
 * transactions are pooled across the accounts it was sent with, and a row counts only when both its
 * client and account match, so an account the caller pairs with the wrong client adds nothing.
 * Net flow is Completed deposits minus Completed withdrawals, as a decimal string. One aggregate
 * query; raw transactions are never returned. The read is audited as one Read entry.
 */
const { AppError } = require('@crm/shared');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CLIENTS = 100;
const MAX_ACCOUNTS_PER_CLIENT = 100;
const MAX_WINDOW_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

const SIGNALS_SQL = `
  WITH requested AS (
    SELECT * FROM unnest($1::uuid[], $2::uuid[]) AS r(client_id, account_id)
  )
  SELECT r.client_id::text AS client_id,
         max(t.date) AS last_transaction_date,
         count(t.transaction_id) FILTER (WHERE t.date >= $3 AND t.date <= $4)::integer AS recent_count,
         count(t.transaction_id) FILTER (WHERE t.date >= $5 AND t.date < $3)::integer AS previous_count,
         coalesce(sum(CASE t.transaction_type WHEN 'Deposit' THEN t.amount ELSE -t.amount END)
           FILTER (WHERE t.status = 'Completed' AND t.date >= $3 AND t.date <= $4), 0)::numeric(17,2)::text AS recent_net_flow,
         coalesce(sum(CASE t.transaction_type WHEN 'Deposit' THEN t.amount ELSE -t.amount END)
           FILTER (WHERE t.status = 'Completed' AND t.date >= $5 AND t.date < $3), 0)::numeric(17,2)::text AS previous_net_flow,
         count(t.transaction_id) FILTER (WHERE t.status = 'Failed' AND t.date >= $3 AND t.date <= $4)::integer AS recent_failed_count
  FROM requested r
  LEFT JOIN transaction t ON t.account_id = r.account_id AND t.client_id = r.client_id AND t.date <= $4
  GROUP BY r.client_id`;

function invalid(details) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', details);
}

/** The checked body: windowDays and de-duplicated, lowercase clients. */
function parseBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid([{ field: 'body', issue: 'must be a JSON object' }]);
  const extra = Object.keys(body).filter((k) => k !== 'windowDays' && k !== 'clients');
  if (extra.length) invalid(extra.map((field) => ({ field, issue: 'is not accepted' })));
  const { windowDays, clients } = body;
  const details = [];
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > MAX_WINDOW_DAYS) {
    details.push({ field: 'windowDays', issue: `must be a whole number from 1 to ${MAX_WINDOW_DAYS}` });
  }
  if (!Array.isArray(clients) || clients.length < 1 || clients.length > MAX_CLIENTS) {
    details.push({ field: 'clients', issue: `must be a list of 1 to ${MAX_CLIENTS} clients` });
  }
  if (details.length) invalid(details);

  const byClient = new Map();
  clients.forEach((client, index) => {
    const ok = client && typeof client === 'object' && typeof client.clientId === 'string' && UUID.test(client.clientId)
      && Array.isArray(client.accountIds) && client.accountIds.length >= 1 && client.accountIds.length <= MAX_ACCOUNTS_PER_CLIENT
      && client.accountIds.every((id) => typeof id === 'string' && UUID.test(id));
    if (!ok) {
      details.push({ field: `clients[${index}]`, issue: `needs a clientId UUID and 1 to ${MAX_ACCOUNTS_PER_CLIENT} accountIds UUIDs` });
      return;
    }
    const id = client.clientId.toLowerCase();
    const accounts = byClient.get(id) || new Set();
    client.accountIds.forEach((a) => accounts.add(a.toLowerCase()));
    byClient.set(id, accounts);
  });
  if (details.length) invalid(details);
  return { windowDays, clients: [...byClient].map(([clientId, accounts]) => ({ clientId, accountIds: [...accounts] })) };
}

const iso = (value) => (value == null ? null : new Date(value).toISOString());

/**
 * @param {{ db: { withTransaction: Function, writeAudit: Function }, now?: () => Date }} deps  `now` is for tests
 */
function createSignalRoutes({ db, now = () => new Date() }) {
  async function signals(req, res) {
    const { windowDays, clients } = parseBody(req.body);
    const to = now();
    const recentFrom = new Date(to.getTime() - windowDays * DAY_MS);
    const previousFrom = new Date(to.getTime() - 2 * windowDays * DAY_MS);
    // One (client, account) pair per row, so each account is matched only with its own client.
    const pairs = clients.flatMap((c) => c.accountIds.map((a) => [c.clientId, a]));

    const rows = await db.withTransaction(async (tx) => {
      const result = await tx.query(SIGNALS_SQL, [
        pairs.map((p) => p[0]), pairs.map((p) => p[1]), recentFrom, to, previousFrom,
      ]);
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'transactions:signals',
        agentId: req.caller.clientId,
        afterValue: { windowDays, clientCount: clients.length },
      });
      return result.rows;
    });

    const byClient = new Map(rows.map((r) => [r.client_id, r]));
    res.json({
      items: clients.map(({ clientId }) => {
        const r = byClient.get(clientId) || {};
        return {
          clientId,
          lastTransactionDate: iso(r.last_transaction_date),
          recentCount: r.recent_count ?? 0,
          previousCount: r.previous_count ?? 0,
          recentNetFlow: r.recent_net_flow ?? '0.00',
          previousNetFlow: r.previous_net_flow ?? '0.00',
          recentFailedCount: r.recent_failed_count ?? 0,
        };
      }),
    });
  }

  return { signals };
}

module.exports = { createSignalRoutes, parseBody, SIGNALS_SQL, MAX_CLIENTS };
