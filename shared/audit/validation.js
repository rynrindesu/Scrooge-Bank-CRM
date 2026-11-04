'use strict';

const { AppError } = require('../errors');

const QUERY_FIELDS = new Set([
  'entityId', 
  'agentId', 
  'crudAction', 
  'attributeName', 
  'from', 
  'to',
  'includeAuditReads', 
  'includeListReads',
  'page', 
  'pageSize',
]);

const CRUD_ACTIONS = new Set(['Create', 'Read', 'Update', 'Delete']);

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}

function positiveInteger(value, field, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.trim() !== value || !/^[1-9]\d*$/.test(value)) {
    invalid(field, 'must be a positive integer');
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > max) {
    invalid(field, `must be a safe integer at most ${max}`);
  }
  return number;
}

function exactText(value, field, max) {
  if (typeof value !== 'string') invalid(field, 'must be a string');
  if (max !== undefined && value.length > max) {
    invalid(field, `must contain at most ${max} characters`);
  }
  // These are exact-match filters: whitespace and empty strings are significant.
  return value;
}

function boolean(value, field, fallback) {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  invalid(field, 'must be true or false');
}

function timestamp(value, field) {
  // UTC can be expressed as Z or +00:00. The round-trip check rejects normalized
  // dates such as February 30 without discarding the supplied fractional digits.
  if (typeof value !== 'string' || value.trim() !== value ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value) ||
      value.startsWith('0000-') ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    invalid(field, 'must be a valid UTC timestamp ending in Z or +00:00');
  }
  return value;
}

function instantKey(value) {
  const utc = value.replace(/\+00:00$/, 'Z');
  const [seconds, fraction = ''] = utc.slice(0, -1).split('.');
  // Date.parse loses sub-millisecond precision. Compare the original digits,
  // dropping trailing zeros so .1Z and .100000Z represent the same instant.
  return `${seconds}.${fraction.replace(/0+$/, '')}`;
}

/**
 * Parse Express query values into validated audit-log filters.
 * Only omitted values receive defaults; supplied values must be scalar strings.
 * Optional exact-match filters and timestamps are preserved as supplied.
 * Unknown parameters are rejected, following the service validation convention.
 * This function performs no database, request, or logging side effects.
 */
function parseAuditLogQuery(query = {}) {

  //checks if query is an object, else reject
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    invalid('query', 'must be an object');
  }

  // checks whether fields match the parameters allowed
  for (const field of Object.keys(query)) {
    if (!QUERY_FIELDS.has(field)) invalid(field, 'is not supported');
  }

  //builds the response
  const filters = {
    page: positiveInteger(query.page, 'page', 1, Number.MAX_SAFE_INTEGER),
    pageSize: positiveInteger(query.pageSize, 'pageSize', 20, 100),
    includeAuditReads: boolean(query.includeAuditReads, 'includeAuditReads', false),
    // Existing API callers retain their results; the Audit page explicitly hides lists.
    includeListReads: boolean(query.includeListReads, 'includeListReads', true),
  };

  //adding information to "filters", which is one of the columns in the items in the response that can be filtered in and out
  for (const field of ['entityId', 'agentId']) {
    if (query[field] !== undefined) filters[field] = exactText(query[field], field, 255);
  }
  if (query.attributeName !== undefined) {
    filters.attributeName = exactText(query.attributeName, 'attributeName');
  }
  if (query.crudAction !== undefined) {
    if (!CRUD_ACTIONS.has(query.crudAction)) {
      invalid('crudAction', 'must be Create, Read, Update or Delete');
    }
    filters.crudAction = query.crudAction;
  }
  for (const field of ['from', 'to']) {
    if (query[field] !== undefined) filters[field] = timestamp(query[field], field);
  }
  if (filters.from !== undefined && filters.to !== undefined &&
      instantKey(filters.from) > instantKey(filters.to)) {
    invalid('to', 'must be at or after from');
  }

  return filters;
}

module.exports = { parseAuditLogQuery };
