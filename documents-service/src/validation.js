'use strict';
const { AppError } = require('@crm/shared');

const DOC_TYPES = ['NRIC', 'Passport'];

// Client fields (Feature 2) that an NRIC or passport doesn't provide, so the
// agent types them in before uploading. The identity fields come from
// extraction. Values are only shape-checked here: the full rules (formats,
// enums, conditional employment fields, uniqueness) live in client-service's
// createClientRecord(), which checks them on confirm. Duplicating them here
// would let the two drift apart.
const MANUAL_FIELDS = [
  'email', 'phoneNumber', 'address', 'city', 'state', 'country', 'postalCode',
  'employmentStatus', 'occupation', 'employerName', 'sourceOfIncome', 'annualIncomeBracket',
];
const MAX_FIELD_LENGTH = 254;

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value, field) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    invalid(field, 'must be a UUID');
  return value.toLowerCase();
}

function manualFields(value) {
  if (!isObject(value)) invalid('manualFields', 'must be an object');
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!MANUAL_FIELDS.includes(key)) invalid(`manualFields.${key}`, 'is not a field entered before upload');
    if (typeof raw !== 'string') invalid(`manualFields.${key}`, 'must be a string');
    const text = raw.trim();
    if (!text || text.length > MAX_FIELD_LENGTH)
      invalid(`manualFields.${key}`, `must contain 1-${MAX_FIELD_LENGTH} characters (omit fields that don't apply)`);
    out[key] = text;
  }
  return out;
}

/** POST /api/onboarding/jobs body: { docType, manualFields }. */
function createJobInput(body) {
  if (!isObject(body)) invalid('body', 'must be a JSON object');
  for (const key of Object.keys(body))
    if (!['docType', 'manualFields'].includes(key)) invalid(key, 'is not supported');
  if (!DOC_TYPES.includes(body.docType)) invalid('docType', `must be one of ${DOC_TYPES.join(', ')}`);
  return { docType: body.docType, manualFields: manualFields(body.manualFields) };
}

module.exports = { DOC_TYPES, MANUAL_FIELDS, invalid, uuid, createJobInput };
