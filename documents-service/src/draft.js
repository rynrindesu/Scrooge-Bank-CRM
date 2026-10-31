'use strict';
/**
 * The draft an agent reviews (manual fields + extracted fields, in client-service's
 * field names), the confirm call's idempotency key, and audit masking.
 */
const { createHash } = require('node:crypto');
const { toCountryName } = require('@crm/shared');
const { CONFIRM_FIELDS } = require('./validation');

// Extracted fields that map one-to-one onto client fields. The ID number is
// stored per document type (idNumber / passportNumber) and becomes identityNumber.
// address and postalCode come from the back of an NRIC, when it was uploaded.
const EXTRACTED_AS_IS = [
  'fullName', 'firstName', 'lastName', 'dateOfBirth', 'gender', 'countryOfBirth', 'nationality', 'expiryDate',
  'address', 'postalCode',
];

/**
 * Merges a job's manualFields and extractedFields into one flat draft with every
 * CONFIRM_FIELDS key (null where nothing is known yet).
 */
function draftFields(row) {
  const draft = Object.fromEntries(CONFIRM_FIELDS.map((field) => [field, null]));
  for (const [field, value] of Object.entries(row.manual_fields || {}))
    if (field in draft) draft[field] = value;
  const extracted = row.extracted_fields || {};
  const valueOf = (field) => extracted[field]?.value ?? null;
  for (const field of EXTRACTED_AS_IS) if (valueOf(field) !== null) draft[field] = valueOf(field);
  // Documents print countries as codes or words ("D", "JPN", "SINGAPORE"); show the
  // country list's name, as client-service stores it. Unlisted values (e.g. XXA,
  // stateless) stay as read, so the agent has to choose a country.
  for (const field of ['countryOfBirth', 'nationality']) {
    if (draft[field]) draft[field] = toCountryName(draft[field]) || draft[field];
  }
  const number = valueOf(row.doc_type === 'Passport' ? 'passportNumber' : 'idNumber');
  if (number !== null) draft.identityNumber = number;
  return draft;
}

/** RFC 4122 UUID v5 (SHA-1, name-based): the same name always gives the same UUID. */
function uuidV5(name, namespace) {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(name)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// RFC 4122's URL namespace. Fixed forever: changing it would change every key.
const KEY_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';

/**
 * Idempotency-Key for creating the client from this job ("hash(jobId)" in the
 * spec). Every confirm retry for a job sends the same key, so client-service
 * returns the first result instead of creating a second client.
 */
function confirmKey(jobId) {
  return uuidV5(`onboarding-confirm-${jobId}`, KEY_NAMESPACE);
}

// Audit rows show that a personal field was corrected without storing the value
// (the same masks client-service uses for its own audit rows).
const initial = (value) => `${value[0]}***`;
const maskers = {
  fullName: initial,
  firstName: initial,
  lastName: initial,
  address: initial,
  dateOfBirth: () => '****-**-**',
  postalCode: () => '***',
  identityNumber: (value) => `***${value.slice(-1)}`,
  email: (value) => {
    const at = value.lastIndexOf('@');
    return at > 0 ? `${value[0]}***${value.slice(at)}` : '***';
  },
  phoneNumber: (value) => `***${value.slice(-4)}`,
};

function maskAuditValue(field, value) {
  if (value === null || value === undefined || value === '') return null;
  const mask = maskers[field];
  return mask ? mask(String(value)) : value;
}

module.exports = { draftFields, uuidV5, confirmKey, maskAuditValue };
