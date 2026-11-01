'use strict';

const shared = require('@crm/shared');

function invalid(field, issue) {
  throw new shared.AppError('VALIDATION_FAILED', 'Check the highlighted fields.', [{ field, issue }]);
}

function integerParameter(value, field, fallback, min, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new shared.AppError('VALIDATION_FAILED', `${field} must be an integer`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new shared.AppError(
      'VALIDATION_FAILED', `${field} must be between ${min} and ${max}`
    );
  }
  return number;
}

function uuidParameter(value, field) {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  if (!uuid.test(value)) {
    throw new shared.AppError('VALIDATION_FAILED', `${field} must be a UUID`);
  }
  return value;
}

function clientIdParameter(value) {
  return uuidParameter(value, 'clientId');
}

function pagination(query, extraFields = []) {
  for (const field of Object.keys(query)) {
    if (!['page', 'pageSize', ...extraFields].includes(field)) {
      throw new shared.AppError(
        'VALIDATION_FAILED', `Unsupported query parameter: ${field}`
      );
    }
  }
  const page = integerParameter(query.page, 'page', 1, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = integerParameter(query.pageSize, 'pageSize', 20, 1, 100);
  if (!Number.isSafeInteger((page - 1) * pageSize)) {
    throw new shared.AppError('VALIDATION_FAILED', 'Page is too large');
  }
  return { page, pageSize };
}

// Optional client status filter for the Admin list.
function clientStatusParameter(value) {
  if (value === undefined) return undefined;
  if (value !== 'Active' && value !== 'Deactivated') {
    throw new shared.AppError('VALIDATION_FAILED', 'status must be Active or Deactivated');
  }
  return value;
}

// Optional name / client ID / email search for the Admin list.
function searchParameter(value) {
  if (value === undefined) return undefined;
  const search = typeof value === 'string' ? value.trim() : '';
  if (search.length < 1 || search.length > 100) {
    throw new shared.AppError('VALIDATION_FAILED', 'search must be between 1 and 100 characters');
  }
  return search;
}

module.exports = {
  invalid, integerParameter, uuidParameter, clientIdParameter, clientStatusParameter, searchParameter,
  pagination
};
