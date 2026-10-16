'use strict';
/**
 * Validates the query string of a list endpoint (page, pageSize, filters, from/to).
 * Returns clean values, or throws one VALIDATION_FAILED error listing every problem.
 * Pure parsing: it never touches the database and never echoes what the caller sent.
 */
const { AppError } = require('@crm/shared');

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 1000000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Validates page numbers
function positiveInt(value, field, fallback, max, problems) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    problems.push({ field, issue: 'must be a positive integer' });
    return fallback;
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > max) {
    problems.push({ field, issue: `must be at most ${max}` });
    return fallback;
  }
  return n;
}

/**
 * "2026-10-04" or "2026-10-04T08:30:00Z" (UTC, optional milliseconds). A date alone means the
 * start of that day for `from` and the end of that day for `to`, so both ends are inclusive.
 * Returns a Date, or null (after recording the problem) when the value is not a real date.
 */
function parseDate(value, field, { endOfDay }, problems) {
  if (typeof value !== 'string') {
    problems.push({ field, issue: 'must be an ISO 8601 UTC date or timestamp' });
    return null;
  }
  let parts;
  let match = DATE_ONLY.exec(value);
  if (match) {
    const [y, mo, d] = match.slice(1, 4).map(Number);
    parts = endOfDay ? [y, mo, d, 23, 59, 59, 999] : [y, mo, d, 0, 0, 0, 0];
  } else if ((match = TIMESTAMP.exec(value))) {
    const [y, mo, d, h, mi, s] = match.slice(1, 7).map(Number);
    parts = [y, mo, d, h, mi, s, match[7] ? Number(match[7].padEnd(3, '0')) : 0];
  } else {
    problems.push({ field, issue: 'must be an ISO 8601 UTC date or timestamp' });
    return null;
  }
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, ...parts.slice(2)));
  // Date.UTC rolls impossible values over (Feb 30 becomes Mar 2), so check the date round-trips.
  const real = date.getUTCFullYear() === parts[0] && date.getUTCMonth() === parts[1] - 1 && date.getUTCDate() === parts[2];
  if (!real) {
    problems.push({ field, issue: 'is not a real date' });
    return null;
  }
  return date;
}

/**
 * Validates the query string of a list endpoint.
 *
 * @param {object} query  req.query
 * @param {{ enums?: Record<string, string[]>, uuids?: string[], dateRange?: boolean }} [spec]
 *   enums: filter name to its allowed values. uuids: names of filters that must be a UUID (kept in
 *   lower case). dateRange: also accept `from` and `to`.
 * @returns {{ page, pageSize, offset, filters, from, to }}
 * @throws AppError VALIDATION_FAILED listing every problem, never echoing the supplied values
 */
function parseListQuery(query, { enums = {}, uuids = [], dateRange = false } = {}) {
  const problems = [];
  const input = query && typeof query === 'object' ? query : {};
  const allowed = new Set([
    'page',
    'pageSize',
    ...Object.keys(enums),
    ...uuids,
    ...(dateRange ? ['from', 'to'] : []),
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) problems.push({ field: key, issue: 'is not a supported filter' });
  }

  const page = positiveInt(input.page, 'page', 1, MAX_PAGE, problems);
  const pageSize = positiveInt(input.pageSize, 'pageSize', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, problems);

  const filters = {};
  for (const [name, values] of Object.entries(enums)) {
    const value = input[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !values.includes(value)) {
      problems.push({ field: name, issue: `must be one of ${values.join(', ')}` });
    } else {
      filters[name] = value;
    }
  }

  for (const name of uuids) {
    const value = input[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !UUID.test(value)) {
      problems.push({ field: name, issue: 'must be a UUID' });
    } else {
      filters[name] = value.toLowerCase();
    }
  }

  let from = null;
  let to = null;
  if (dateRange) {
    if (input.from !== undefined) from = parseDate(input.from, 'from', { endOfDay: false }, problems);
    if (input.to !== undefined) to = parseDate(input.to, 'to', { endOfDay: true }, problems);
    if (from && to && from > to) problems.push({ field: 'from', issue: 'must not be after to' });
  }

  if (problems.length) throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', problems);
  return { page, pageSize, offset: (page - 1) * pageSize, filters, from, to };
}

module.exports = { parseListQuery, positiveInt, parseDate, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE };
