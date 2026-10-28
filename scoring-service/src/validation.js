'use strict';
/** Query and path checks for the churn-score routes. Each throws VALIDATION_FAILED with details. */
const { AppError } = require('@crm/shared');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RISK_LEVELS = ['Low', 'Med', 'High', 'Unscored'];

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field, 'must be a UUID');
  return value.toLowerCase();
}

function wholeNumber(value, field, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    invalid(field, `must be a whole number from 1 to ${max}`);
  }
  return Number(value);
}

/**
 * ?riskLevel=&page=&pageSize= (STD-API-08/09). riskLevel matches the enum ignoring case, so the
 * spec's ?riskLevel=high works; it comes back in the enum's own spelling.
 */
function listQuery(query) {
  for (const field of Object.keys(query)) {
    if (!['riskLevel', 'page', 'pageSize'].includes(field)) invalid(field, 'is not a supported query parameter');
  }
  let riskLevel;
  if (query.riskLevel !== undefined) {
    riskLevel = RISK_LEVELS.find((level) => typeof query.riskLevel === 'string' && level.toLowerCase() === query.riskLevel.toLowerCase());
    if (!riskLevel) invalid('riskLevel', `must be one of ${RISK_LEVELS.join(', ')}`);
  }
  const page = wholeNumber(query.page, 'page', 1, 100000);
  const pageSize = wholeNumber(query.pageSize, 'pageSize', 20, 100);
  return { riskLevel, page, pageSize };
}

/** Recalculation takes no body fields and no query (an empty JSON object or no body at all). */
function noInput(req) {
  if (Object.keys(req.query).length) invalid('query', 'Query parameters are not accepted');
  const body = req.body;
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
    invalid('body', 'must be empty');
  }
}

module.exports = { uuid, listQuery, noInput, RISK_LEVELS };
