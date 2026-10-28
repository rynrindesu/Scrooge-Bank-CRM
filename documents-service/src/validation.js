'use strict';
const { AppError } = require('@crm/shared');

const DOC_TYPES = ['NRIC', 'Passport'];
const STATUSES = ['Open', 'ExtractionPending', 'ManualReview', 'ExtractionReady', 'Confirmed', 'Discarded'];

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
// Everything the agent submits on confirm: the ID fields (extracted, then
// reviewed) plus the manual ones. identityType is not here: it is the job's
// docType, so the document and the client record can't disagree.
const CONFIRM_FIELDS = [
  'fullName', 'firstName', 'lastName', 'identityNumber', 'dateOfBirth', 'gender',
  'countryOfBirth', 'nationality', 'expiryDate', ...MANUAL_FIELDS,
];
const MAX_REASON_LENGTH = 500;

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

/**
 * POST /api/onboarding/jobs body: { docType, manualFields, includeBack? }.
 * includeBack (NRIC only) asks for a second upload URL for the back of the card,
 * whose address extraction reads too.
 */
function createJobInput(body) {
  if (!isObject(body)) invalid('body', 'must be a JSON object');
  for (const key of Object.keys(body))
    if (!['docType', 'manualFields', 'includeBack'].includes(key)) invalid(key, 'is not supported');
  if (!DOC_TYPES.includes(body.docType)) invalid('docType', `must be one of ${DOC_TYPES.join(', ')}`);
  const includeBack = body.includeBack ?? false;
  if (typeof includeBack !== 'boolean') invalid('includeBack', 'must be true or false');
  if (includeBack && body.docType !== 'NRIC') invalid('includeBack', 'only an NRIC has a back to upload');
  return { docType: body.docType, manualFields: manualFields(body.manualFields), includeBack };
}

/** GET /api/onboarding/jobs/{jobId}/document query: ?side=front|back (default front). */
function documentQuery(query) {
  for (const key of Object.keys(query)) if (key !== 'side') invalid(key, 'is not supported');
  const side = query.side ?? 'front';
  if (!['front', 'back'].includes(side)) invalid('side', 'must be front or back');
  return { side };
}

/**
 * POST /api/onboarding/jobs/{jobId}/confirm body: { fields }, the reviewed and
 * corrected draft. Shape-checked only, like manualFields: client-service's
 * createClientRecord() applies the full rules. Empty values become null.
 */
function confirmJobInput(body) {
  if (!isObject(body)) invalid('body', 'must be a JSON object');
  for (const key of Object.keys(body)) if (key !== 'fields') invalid(key, 'is not supported');
  if (!isObject(body.fields)) invalid('fields', 'must be an object');
  const fields = {};
  for (const key of CONFIRM_FIELDS) fields[key] = null;
  for (const [key, raw] of Object.entries(body.fields)) {
    if (!CONFIRM_FIELDS.includes(key)) invalid(key, 'is not a client field');
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== 'string') invalid(key, 'must be a string');
    const text = raw.trim();
    if (text.length > MAX_FIELD_LENGTH) invalid(key, `must be at most ${MAX_FIELD_LENGTH} characters`);
    fields[key] = text || null;
  }
  return { fields };
}

/** PUT /api/onboarding/jobs/{jobId}/discard body: { reason } (required, STD-API status change). */
function discardJobInput(body) {
  if (!isObject(body)) invalid('body', 'must be a JSON object');
  for (const key of Object.keys(body)) if (key !== 'reason') invalid(key, 'is not supported');
  if (typeof body.reason !== 'string' || !body.reason.trim()) invalid('reason', 'is required');
  const reason = body.reason.trim();
  if (reason.length > MAX_REASON_LENGTH) invalid('reason', `must be at most ${MAX_REASON_LENGTH} characters`);
  // Line breaks are fine in a written reason; other control characters are not.
  if (/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) invalid('reason', 'must not contain control characters');
  return { reason };
}

/** STD-API-08 paging value: a positive integer up to `max`, or `fallback` when absent. */
function pageNumber(value, field, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) invalid(field, 'must be a positive integer');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > max) invalid(field, `must be at most ${max}`);
  return n;
}

/**
 * GET /api/onboarding/jobs query: ?status=ManualReview,ExtractionReady&agentId=&page=&pageSize=.
 * status is a comma-separated list (as in the spec's dashboard call); omitted means every status.
 */
function listJobsQuery(query) {
  for (const key of Object.keys(query))
    if (!['status', 'agentId', 'page', 'pageSize'].includes(key)) invalid(key, 'is not a supported filter');
  let statuses = null;
  if (query.status !== undefined) {
    if (typeof query.status !== 'string') invalid('status', 'must be given once, as a comma-separated list');
    statuses = [...new Set(query.status.split(',').map((s) => s.trim()))];
    for (const status of statuses)
      if (!STATUSES.includes(status)) invalid('status', `must be a comma-separated list of ${STATUSES.join(', ')}`);
  }
  return {
    statuses,
    agentId: query.agentId === undefined ? null : uuid(query.agentId, 'agentId'),
    page: pageNumber(query.page, 'page', 1, 1000000),
    pageSize: pageNumber(query.pageSize, 'pageSize', 20, 100),
  };
}

module.exports = {
  DOC_TYPES, STATUSES, MANUAL_FIELDS, CONFIRM_FIELDS, invalid, uuid,
  createJobInput, documentQuery, listJobsQuery, confirmJobInput, discardJobInput,
};
