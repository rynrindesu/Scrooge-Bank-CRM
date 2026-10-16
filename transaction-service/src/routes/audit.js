'use strict';
/**
 * The audit trail of this service, for Admins: the handler behind
 *   GET /api/admin/transactions/audit   (newest first, filters, cursor paging)
 * Reads this service's own audit_log (which holds the Read entries for client data and the entries
 * the ingestion Lambda writes). Reading the trail is itself recorded, in the same transaction.
 * Paging uses a cursor, not page numbers, so the entry written by each read cannot push older
 * rows between pages while an Admin browses. The Admin-only role check is applied where the route
 * is registered.
 */
const { AppError } = require('@crm/shared');
const { positiveInt, parseDate } = require('../lib/pagination');
const { auditEntry } = require('../lib/mappers');

const ACTIONS = ['Create', 'Read', 'Update', 'Delete'];
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_TEXT = 160;
const ALLOWED = new Set(['pageSize', 'cursor', 'action', 'actorId', 'targetId', 'from', 'to']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const encodeCursor = (row) => Buffer.from(JSON.stringify({ at: row.timestamp, id: row.log_id })).toString('base64url');

/** Returns { at, id } or null when the cursor is not one this service issued. */
function decodeCursor(value) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString());
    const keys = cursor && typeof cursor === 'object' ? Object.keys(cursor).sort().join() : '';
    if (keys !== 'at,id') return null;
    if (typeof cursor.at !== 'string' || !CURSOR_TIME.test(cursor.at) || !Number.isFinite(Date.parse(cursor.at))) return null;
    if (typeof cursor.id !== 'string' || !UUID.test(cursor.id)) return null;
    return { at: cursor.at, id: cursor.id.toLowerCase() };
  } catch {
    return null;
  }
}

/** Validates the query string. Throws one VALIDATION_FAILED listing every problem, never echoing values. */
function parseAuditQuery(query) {
  const problems = [];
  const input = query && typeof query === 'object' ? query : {};
  for (const key of Object.keys(input)) {
    if (!ALLOWED.has(key)) problems.push({ field: key, issue: 'is not a supported filter' });
  }

  const pageSize = positiveInt(input.pageSize, 'pageSize', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, problems);

  let action;
  if (input.action !== undefined) {
    if (typeof input.action !== 'string' || !ACTIONS.includes(input.action)) {
      problems.push({ field: 'action', issue: `must be one of ${ACTIONS.join(', ')}` });
    } else {
      action = input.action;
    }
  }

  const text = {};
  for (const field of ['actorId', 'targetId']) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length < 1 || value.length > MAX_TEXT) {
      problems.push({ field, issue: `must be 1 to ${MAX_TEXT} characters` });
    } else {
      text[field] = value;
    }
  }

  const from = input.from !== undefined ? parseDate(input.from, 'from', { endOfDay: false }, problems) : null;
  const to = input.to !== undefined ? parseDate(input.to, 'to', { endOfDay: false }, problems) : null;
  if (from && to && from >= to) problems.push({ field: 'to', issue: 'must be after from' });

  let cursor = null;
  if (input.cursor !== undefined) {
    cursor = decodeCursor(input.cursor);
    if (!cursor) problems.push({ field: 'cursor', issue: 'is not a valid cursor' });
  }

  if (problems.length) throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', problems);
  return { pageSize, action, actorId: text.actorId, targetId: text.targetId, from, to, cursor };
}

/**
 * @param {{ db: { withTransaction: Function, writeAudit: Function } }} deps
 */
function createAuditRoutes({ db }) {
  async function list(req, res) {
    const q = parseAuditQuery(req.query);

    // Every value is a parameter, so nothing the caller sends is part of the SQL text.
    const params = [];
    const where = [];
    const add = (clause, value) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (q.action) add('crud_action = ?', q.action);
    if (q.actorId) add('agent_id = ?', q.actorId);
    if (q.targetId) add('entity_id = ?', q.targetId);
    if (q.from) add('date_time >= ?', q.from);
    if (q.to) add('date_time < ?', q.to);
    if (q.cursor) {
      params.push(q.cursor.at, q.cursor.id);
      where.push(`(date_time, log_id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    params.push(q.pageSize + 1);

    const body = await db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT log_id, crud_action, entity_id, agent_id, attribute_name, before_value, after_value,
                to_char(date_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp
         FROM audit_log
         ${whereSql}
         ORDER BY date_time DESC, log_id DESC
         LIMIT $${params.length}`,
        params,
      );
      const visible = rows.slice(0, q.pageSize);
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'audit:list',
        agentId: req.user.userId,
        afterValue: { event: 'AUDIT_VIEWED', recordsReturned: visible.length },
      });
      return {
        items: visible.map(auditEntry),
        pageSize: q.pageSize,
        nextCursor: rows.length > q.pageSize ? encodeCursor(visible[visible.length - 1]) : null,
      };
    });

    res.json(body);
  }

  return { list };
}

module.exports = { createAuditRoutes, parseAuditQuery, decodeCursor, encodeCursor };
