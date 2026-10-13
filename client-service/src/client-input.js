'use strict';

const { createHash } = require('node:crypto');
const { AppError } = require('@crm/shared');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const choices = {
  identityType: ['NRIC', 'Passport'],
  gender: ['Male', 'Female', 'Non-binary', 'Prefer not to say'],
  employmentStatus: ['Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student'],
  sourceOfIncome: ['Salary', 'Business Income', 'Investments', 'Pension', 'Family Support'],
  annualIncomeBracket: ['Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999',
    'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above']
};

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the highlighted fields.', [{ field, issue }]);
}

function submissionKey(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    invalid('Idempotency-Key', 'A submission UUID is required.');
  }
  return value.toLowerCase();
}

function dateValue(value, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, 'Use a valid YYYY-MM-DD date.');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    invalid(field, 'Use a valid calendar date.');
  }
  return value;
}

function validateClientInput(raw, now = new Date(), { hasDocument = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Client details are required.');
  const fields = {
    fullName: [1, 200], firstName: [1, 50, true], lastName: [1, 50, true],
    identityType: [1, 20], identityNumber: [1, 32], dateOfBirth: [10, 10], gender: [1, 30],
    countryOfBirth: [1, 100, true], nationality: [1, 50, true], email: [3, 254],
    phoneNumber: [1, 30], address: [5, 100], city: [2, 50], state: [2, 50],
    country: [2, 50], postalCode: [4, 10], employmentStatus: [1, 30],
    occupation: [2, 50, true], employerName: [2, 100, true], sourceOfIncome: [1, 30],
    annualIncomeBracket: [1, 50], expiryDate: [10, 10, true]
  };
  for (const field of Object.keys(raw)) {
    if (!Object.hasOwn(fields, field) && field !== 'reviewed') invalid(field, 'This field is not accepted.');
  }
  // Fixed field order also gives the retry hash a stable representation.
  const input = {};
  for (const [field, [min, max, optional]] of Object.entries(fields)) {
    const value = raw[field];
    if (optional && (value === undefined || value === null || value === '')) {
      input[field] = null;
      continue;
    }
    if (typeof value !== 'string') invalid(field, 'Enter a text value.');
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      invalid(field, `Enter ${min}–${max} characters without control characters.`);
    }
    input[field] = trimmed;
  }
  for (const [field, allowed] of Object.entries(choices)) {
    if (!allowed.includes(input[field])) invalid(field, 'Choose one of the listed options.');
  }
  input.identityNumber = input.identityNumber.toUpperCase();
  const identityPattern = input.identityType === 'NRIC' ? /^[STFGM]\d{7}[A-Z]$/ : /^[A-Z0-9]{5,32}$/;
  if (!identityPattern.test(input.identityNumber)) invalid('identityNumber', 'Enter a valid identity number format.');
  // Format validation is not government identity verification.
  if (input.identityType === 'Passport' && !input.nationality) invalid('nationality', 'Nationality is required for passports.');
  const today = now.toISOString().slice(0, 10);
  dateValue(input.dateOfBirth, 'dateOfBirth');
  const age = Number(today.slice(0, 4)) - Number(input.dateOfBirth.slice(0, 4))
    - (today.slice(5) < input.dateOfBirth.slice(5) ? 1 : 0);
  if (age < 18 || age > 100) invalid('dateOfBirth', 'Client must be between 18 and 100 years old.');
  if (hasDocument && input.identityType === 'Passport' && !input.expiryDate) invalid('expiryDate', 'Passport expiry is required.');
  if (!hasDocument && input.expiryDate) invalid('expiryDate', 'Expiry date requires an attached document.');
  if (input.expiryDate) {
    dateValue(input.expiryDate, 'expiryDate');
    if (input.expiryDate < today) invalid('expiryDate', 'The identity document has expired.');
  }
  input.email = input.email.toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.email)) invalid('email', 'Enter a valid email address.');
  input.phoneNumber = input.phoneNumber.replace(/[\s-]/g, '');
  if (!/^\+[1-9]\d{9,14}$/.test(input.phoneNumber)) invalid('phoneNumber', 'Use +country code and 10–15 digits.');
  const postalPatterns = {
    singapore: /^\d{6}$/, malaysia: /^\d{5}$/, india: /^\d{6}$/, china: /^\d{6}$/,
    australia: /^\d{4}$/, 'united states': /^\d{5}(-\d{4})?$/,
    'united kingdom': /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i
  };
  const postalPattern = postalPatterns[input.country.toLowerCase()] || /^[A-Za-z0-9 -]+$/;
  if (!postalPattern.test(input.postalCode)) invalid('postalCode', 'Enter a valid postal code for this country.');
  if (['Employed', 'Self-Employed'].includes(input.employmentStatus)) {
    if (!input.occupation) invalid('occupation', 'Occupation is required for employed clients.');
    if (!input.employerName) invalid('employerName', 'Employer name is required for employed clients.');
  }
  if (raw.reviewed !== true) invalid('reviewed', 'Confirm that you reviewed the client details and any attached identity document.');
  input.reviewed = true;
  return input;
}

function validateDocument(file) {
  const bytes = file?.buffer;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) invalid('document', 'Select an identity document.');
  if (bytes.length > MAX_FILE_BYTES) invalid('document', 'The document must be 5 MB or smaller.');
  let contentType;
  let extension;
  // Check signatures and end markers instead of trusting browser MIME/name.
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      && bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) {
    contentType = 'image/png'; extension = 'png';
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    contentType = 'image/jpeg'; extension = 'jpg';
  } else if (/^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString('ascii'))
      && /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))) {
    contentType = 'application/pdf'; extension = 'pdf';
  } else {
    invalid('document', 'Select a JPEG, PNG or PDF file with a supported file signature.');
  }
  return { contentType, extension, sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}

module.exports = { MAX_FILE_BYTES, choices, invalid, submissionKey, validateClientInput, validateDocument };
