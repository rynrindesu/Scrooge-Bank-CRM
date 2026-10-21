'use strict';
/**
 * IDT-125: the Admin audit trail for this service's audit_log. Same query
 * parameters and response as user-service's GET /api/users/audit-logs, so the
 * frontend Audit page reads every service the same way:
 *
 *   ?pageSize=&cursor=&action=&actorId=&targetId=&from=&to=
 *   -> { items: [{ logId, action, timestamp, actorId, actorName, targetId,
 *        targetName, attributeName, beforeValue, afterValue }], pageSize, nextCursor }
 *
 * Newest first, with cursor paging: viewing the trail writes a Read entry
 * itself, and offsets would shift by those new rows while an Admin pages.
 * This service has no user table, so actorName and targetName are null.
 */
const { AppError } = require('@crm/shared');

const ACTIONS = ['Create', 'Read', 'Update', 'Delete'];
const FILTERS = ['pageSize', 'cursor', 'action', 'actorId', 'targetId', 'from', 'to'];
const MAX_ID_LENGTH = 160;

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}

// Explicit UTC only. Microseconds are kept so rows sharing a millisecond are
// neither skipped nor repeated between pages.
function timestamp(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) ||
      value.startsWith('0000-') || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19))
    invalid(field, 'must be a valid UTC timestamp');
  return value;
}

/** Comparable form of a timestamp, to microsecond precision. */
function instantKey(value) {
  const [seconds, fraction = ''] = value.slice(0, -1).split('.');
  return `${seconds}.${fraction.padEnd(6, '0')}`;
}

function decodeCursor(value) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) invalid('cursor', 'invalid cursor');
  let cursor;
  try {
    cursor = JSON.parse(Buffer.from(value, 'base64url').toString());
  } catch {
    invalid('cursor', 'invalid cursor');
  }
  if (cursor === null || typeof cursor !== 'object' || Object.keys(cursor).sort().join() !== 'at,id' ||
      typeof cursor.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor.id))
    invalid('cursor', 'invalid cursor');
  return { at: timestamp(cursor.at, 'cursor'), id: cursor.id };
}

const encodeCursor = (row) => Buffer.from(JSON.stringify({ at: row.timestamp, id: row.log_id })).toString('base64url');

/** Validates the query string into filters. Unknown parameters are rejected. */
function auditLogsQuery(query) {
  for (const key of Object.keys(query)) if (!FILTERS.includes(key)) invalid(key, 'is not supported');
  for (const key of FILTERS) if (query[key] !== undefined && typeof query[key] !== 'string') invalid(key, 'must be given once');
  const filters = {};
  if (query.pageSize === undefined) filters.pageSize = 25;
  else {
    if (!/^\d+$/.test(query.pageSize) || Number(query.pageSize) < 1 || Number(query.pageSize) > 100)
      invalid('pageSize', 'must be a whole number from 1 to 100');
    filters.pageSize = Number(query.pageSize);
  }
  if (query.action !== undefined) {
    if (!ACTIONS.includes(query.action)) invalid('action', `must be ${ACTIONS.join(', ')}`);
    filters.action = query.action;
  }
  for (const field of ['actorId', 'targetId']) {
    if (query[field] === undefined) continue;
    const text = query[field].trim();
    if (!text || text.length > MAX_ID_LENGTH) invalid(field, `must contain 1-${MAX_ID_LENGTH} characters`);
    filters[field] = text;
  }
  if (query.from !== undefined) filters.from = timestamp(query.from, 'from');
  if (query.to !== undefined) filters.to = timestamp(query.to, 'to');
  if (filters.from && filters.to && instantKey(filters.from) >= instantKey(filters.to)) invalid('to', 'must be after from');
  if (query.cursor !== undefined) filters.cursor = decodeCursor(query.cursor);
  return filters;
}

/**
 * @param {{ withTransaction: Function, writeAudit: Function }} db
 * @param {string} table  this service's audit table
 */
function createAuditLogs(db, table = 'audit_log') {
  /** GET .../audit-logs (Admin only; the route checks the role). */
  async function list(actor, filters) {
    const params = [];
    const where = [];
    const bind = (value) => `$${params.push(value)}`;
    if (filters.action) where.push(`crud_action = ${bind(filters.action)}`);
    if (filters.actorId) where.push(`agent_id = ${bind(filters.actorId)}`);
    if (filters.targetId) where.push(`entity_id = ${bind(filters.targetId)}`);
    if (filters.from) where.push(`date_time >= ${bind(filters.from)}::timestamptz`);
    if (filters.to) where.push(`date_time < ${bind(filters.to)}::timestamptz`);
    if (filters.cursor)
      where.push(`(date_time, log_id) < (${bind(filters.cursor.at)}::timestamptz, ${bind(filters.cursor.id)}::uuid)`);
    // One extra row tells us whether there is a next page.
    const limit = bind(filters.pageSize + 1);
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT log_id, crud_action, entity_id, agent_id, attribute_name, before_value, after_value,
           to_char(date_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp
         FROM ${table}
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY date_time DESC, log_id DESC
         LIMIT ${limit}`,
        params,
      );
      const visible = rows.slice(0, filters.pageSize);
      // Reading the trail is itself recorded, in the same transaction.
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'audit:list',
        agentId: actor.userId,
        afterValue: { event: 'AUDIT_VIEWED', recordsReturned: visible.length },
      });
      return {
        items: visible.map((row) => ({
          logId: row.log_id,
          action: row.crud_action,
          timestamp: row.timestamp,
          actorId: row.agent_id,
          actorName: null,
          targetId: row.entity_id,
          targetName: null,
          attributeName: row.attribute_name,
          beforeValue: row.before_value,
          afterValue: row.after_value,
        })),
        pageSize: filters.pageSize,
        nextCursor: rows.length > filters.pageSize ? encodeCursor(visible[visible.length - 1]) : null,
      };
    });
  }

  return { list };
}

module.exports = { createAuditLogs, auditLogsQuery };
