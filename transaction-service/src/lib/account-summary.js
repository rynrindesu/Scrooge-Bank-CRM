'use strict';
/**
 * Pure helpers for POST /api/transactions/account-summaries: checking the request body, writing a
 * database row as the response item, and working out the "as of" time from a transaction file's day.
 * No database and no clock, so tests can call them directly.
 */
const { AppError } = require('@crm/shared');
const { toCents, fromCents } = require('./summary');

const MAX_ACCOUNTS = 100;
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalid = (issue) =>
  new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field: 'accountIds', issue }]);

/**
 * The account IDs from the request body: 1 to 100 UUIDs. Returned lower-case, without repeats.
 * Anything else is a 400, before any query runs.
 */
function parseAccountIds(body) {
  const ids = body && typeof body === 'object' ? body.accountIds : undefined;
  if (!Array.isArray(ids)) throw invalid('must be a list of account IDs');
  if (ids.length < 1 || ids.length > MAX_ACCOUNTS) throw invalid(`must contain 1 to ${MAX_ACCOUNTS} account IDs`);
  if (!ids.every((id) => typeof id === 'string' && UUID.test(id))) throw invalid('every account ID must be a UUID');
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}

/** ISO 8601 UTC with a trailing Z and no ".000", like the examples in the spec. Null stays null. */
function isoSeconds(value) {
  if (value === null || value === undefined) return null;
  return new Date(value).toISOString().replace(/\.000Z$/, 'Z');
}

/** One database row as a response item. Money goes through whole cents, so it is always 2 decimals. */
function summaryItem(row) {
  return {
    accountId: row.account_id,
    netFlow: fromCents(toCents(row.net_flow)),
    pendingCount: Number(row.pending_count),
    lastTransactionDate: isoSeconds(row.last_transaction_date),
  };
}

/**
 * The end of a Singapore day as a UTC instant, from the file's day "YYYYMMDD".
 * 20261016 -> "2026-10-16T15:59:59Z" (23:59:59 in Singapore). No day, or one that is not a real date, gives null.
 */
function asOfFromFileDay(fileDay) {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(fileDay || '');
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const midnight = Date.UTC(year, month - 1, day);
  const check = new Date(midnight);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return isoSeconds(new Date(midnight - SGT_OFFSET_MS + DAY_MS - 1000));
}

module.exports = { MAX_ACCOUNTS, parseAccountIds, summaryItem, asOfFromFileDay, isoSeconds };
