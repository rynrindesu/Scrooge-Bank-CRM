'use strict';

const { toCountryName } = require('@crm/shared');
const { invalid } = require('../validation/params');

const choices = {
  identityType: ['NRIC', 'Passport'],
  gender: ['Male', 'Female', 'Non-binary', 'Prefer not to say'],
  employmentStatus: ['Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student'],
  sourceOfIncome: ['Salary', 'Business Income', 'Investments', 'Pension', 'Family Support'],
  annualIncomeBracket: ['Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999',
    'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above']
};

// [min, max, optional]. Fixed field order also gives the retry hash a stable representation.
const fieldRules = {
  fullName: [1, 200], firstName: [1, 50, true], lastName: [1, 50, true],
  identityType: [1, 20], identityNumber: [1, 32], dateOfBirth: [10, 10], gender: [1, 30],
  countryOfBirth: [1, 100, true], nationality: [1, 50, true], email: [3, 254],
  phoneNumber: [1, 30], address: [5, 100], city: [2, 50], state: [2, 50],
  country: [2, 50], postalCode: [4, 10], employmentStatus: [1, 30],
  occupation: [2, 50, true], employerName: [2, 100, true], sourceOfIncome: [1, 30],
  annualIncomeBracket: [1, 50], expiryDate: [10, 10, true]
};

// Identity fields stay tied to the uploaded document, so they are not editable here.
const editableFields = ['fullName', 'firstName', 'lastName', 'dateOfBirth', 'gender',
  'countryOfBirth', 'nationality', 'email', 'phoneNumber', 'address', 'city', 'state',
  'country', 'postalCode', 'employmentStatus', 'occupation', 'employerName',
  'sourceOfIncome', 'annualIncomeBracket'];
const readOnlyFields = ['clientId', 'assignedAgentId', 'status', 'verificationStatus',
  'deactivationReason', 'identityType', 'identityNumber', 'expiryDate', 'createdBy',
  'onboardingJobId', 'createdAt', 'updatedAt'];

const postalPatterns = {
  singapore: /^\d{6}$/, malaysia: /^\d{5}$/, india: /^\d{6}$/, china: /^\d{6}$/,
  australia: /^\d{4}$/, 'united states': /^\d{5}(-\d{4})?$/,
  'united kingdom': /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i
};

function dateValue(value, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, 'Use a valid YYYY-MM-DD date.');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    invalid(field, 'Use a valid calendar date.');
  }
  return value;
}

// Names are stored in capitals, as printed on NRICs and passports, so manual entry,
// onboarding and edits all store the same name the same way.
const nameFields = ['fullName', 'firstName', 'lastName'];

function textValue(field, value) {
  const [min, max, optional] = fieldRules[field];
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (typeof value !== 'string') invalid(field, 'Enter a text value.');
  // Upper-cased before the length check: a few letters (e.g. ß -> SS) get longer.
  const trimmed = nameFields.includes(field) ? value.trim().toUpperCase() : value.trim();
  if (trimmed.length < min || trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    invalid(field, `Enter ${min}–${max} characters without control characters.`);
  }
  return trimmed;
}

// Each rule below checks only fields present in input, so creation and partial
// updates share them. Creation runs them in its original precedence order.
function checkChoices(input) {
  for (const [field, allowed] of Object.entries(choices)) {
    if (field in input && !allowed.includes(input[field])) invalid(field, 'Choose one of the listed options.');
  }
}

// Country fields take any spelling on the shared list ("SG", "sgp", "Singaporean")
// and store its one standard name, so the same country is never stored two ways.
const countryFields = ['countryOfBirth', 'nationality', 'country'];

function checkCountries(input) {
  for (const field of countryFields) {
    if (!(field in input) || input[field] === null) continue;
    const name = toCountryName(input[field]);
    if (!name) invalid(field, 'Choose a country from the list.');
    input[field] = name;
  }
}

function checkIdentity(input) {
  input.identityNumber = input.identityNumber.toUpperCase();
  const identityPattern = input.identityType === 'NRIC' ? /^[STFGM]\d{7}[A-Z]$/ : /^[A-Z0-9]{5,32}$/;
  if (!identityPattern.test(input.identityNumber)) invalid('identityNumber', 'Enter a valid identity number format.');
}

function checkNationality(record) {
  // Required for every client (an NRIC does not print it, so the agent enters it).
  // Format validation is not government identity verification.
  if (!record.nationality) invalid('nationality', 'Nationality is required.');
}

function checkDateOfBirth(input, today) {
  if (!('dateOfBirth' in input)) return;
  dateValue(input.dateOfBirth, 'dateOfBirth');
  const age = Number(today.slice(0, 4)) - Number(input.dateOfBirth.slice(0, 4))
    - (today.slice(5) < input.dateOfBirth.slice(5) ? 1 : 0);
  if (age < 18 || age > 100) invalid('dateOfBirth', 'Client must be between 18 and 100 years old.');
}

function checkContact(input) {
  if ('email' in input) {
    input.email = input.email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(input.email)) invalid('email', 'Enter a valid email address.');
  }
  if ('phoneNumber' in input) {
    input.phoneNumber = input.phoneNumber.replace(/[\s-]/g, '');
    // An 8-digit Singapore number (starting 3, 6, 8 or 9) typed without a country code.
    if (/^[3689]\d{7}$/.test(input.phoneNumber)) input.phoneNumber = `+65${input.phoneNumber}`;
    if (!/^\+[1-9]\d{9,14}$/.test(input.phoneNumber)) invalid('phoneNumber', 'Use +country code and 10–15 digits.');
  }
}

function checkPostalCode(record) {
  // Clients saved before the country list may hold another spelling of their country.
  const country = toCountryName(record.country) || record.country;
  const postalPattern = postalPatterns[country.toLowerCase()] || /^[A-Za-z0-9 -]+$/;
  if (!postalPattern.test(record.postalCode)) invalid('postalCode', 'Enter a valid postal code for this country.');
}

function checkEmployment(record) {
  if (['Employed', 'Self-Employed'].includes(record.employmentStatus)) {
    if (!record.occupation) invalid('occupation', 'Occupation is required for employed clients.');
    if (!record.employerName) invalid('employerName', 'Employer name is required for employed clients.');
  }
}

function validateClientInput(raw, now = new Date()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Client details are required.');
  for (const field of Object.keys(raw)) {
    if (!Object.hasOwn(fieldRules, field) && field !== 'reviewed') invalid(field, 'This field is not accepted.');
  }
  const input = {};
  for (const field of Object.keys(fieldRules)) input[field] = textValue(field, raw[field]);
  checkChoices(input);
  checkCountries(input);
  checkIdentity(input);
  checkNationality(input);
  const today = now.toISOString().slice(0, 10);
  checkDateOfBirth(input, today);
  // NRICs have no expiry date, so none is stored for them.
  if (input.identityType === 'NRIC') input.expiryDate = null;
  if (input.identityType === 'Passport' && !input.expiryDate) invalid('expiryDate', 'Passport expiry is required.');
  if (input.expiryDate) {
    dateValue(input.expiryDate, 'expiryDate');
    if (input.expiryDate < today) invalid('expiryDate', 'The identity document has expired.');
  }
  checkContact(input);
  checkPostalCode(input);
  checkEmployment(input);
  if (raw.reviewed !== true) invalid('reviewed', 'Confirm that you reviewed the client details against the identity document.');
  input.reviewed = true;
  return input;
}

// A partial update: only the submitted fields, normalized as on creation.
// Rules that depend on other fields run later against the stored client.
function validateClientUpdate(raw, now = new Date()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Client details are required.');
  for (const field of Object.keys(raw)) {
    if (readOnlyFields.includes(field)) invalid(field, 'This field cannot be changed.');
    if (!editableFields.includes(field)) invalid(field, 'This field is not accepted.');
  }
  const changes = {};
  for (const field of editableFields) {
    if (Object.hasOwn(raw, field)) changes[field] = textValue(field, raw[field]);
  }
  if (!Object.keys(changes).length) invalid('payload', 'Provide at least one field to update.');
  checkChoices(changes);
  checkCountries(changes);
  checkDateOfBirth(changes, now.toISOString().slice(0, 10));
  checkContact(changes);
  return changes;
}

// Cross-field rules for an update, checked against the stored client merged with the changes.
function checkClientUpdate(record, changes) {
  if ('nationality' in changes) checkNationality(record);
  if ('country' in changes || 'postalCode' in changes) checkPostalCode(record);
  if (['employmentStatus', 'occupation', 'employerName'].some(field => field in changes)) checkEmployment(record);
}

// Deactivation and account closure take { reason }, kept in the record and the audit.
function validateReason(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('reason', 'A reason is required.');
  for (const field of Object.keys(raw)) {
    if (field !== 'reason') invalid(field, 'This field is not accepted.');
  }
  if (typeof raw.reason !== 'string' || !raw.reason.trim()) invalid('reason', 'A reason is required.');
  const reason = raw.reason.trim();
  if (reason.length > 500) invalid('reason', 'Enter a reason of 500 characters or fewer.');
  // Line breaks are allowed in a written reason; other control characters are not.
  if (/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) invalid('reason', 'Remove control characters from the reason.');
  return reason;
}

// Reactivation takes { reason, assignedAgentId? }; without an agent the previous one is kept.
function validateReactivation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('reason', 'A reason is required.');
  const { assignedAgentId, ...rest } = raw;
  const reason = validateReason(rest);
  if (assignedAgentId === undefined) return { reason };
  if (typeof assignedAgentId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(assignedAgentId)) {
    invalid('assignedAgentId', 'Choose an agent by their user ID.');
  }
  return { reason, assignedAgentId: assignedAgentId.toLowerCase() };
}

// Money arrives as a decimal string (never a JS number) and fits numeric(15,2).
function depositValue(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(trimmed)) {
    invalid('initialDeposit', 'Enter an amount of 0.00 or more as text, with up to 2 decimal places.');
  }
  const [units, fraction = ''] = trimmed.split('.');
  return `${BigInt(units)}.${fraction.padEnd(2, '0')}`;
}

function validateAccountInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Account details are required.');
  for (const field of Object.keys(raw)) {
    if (!['type', 'currency', 'branchId', 'initialDeposit'].includes(field)) invalid(field, 'This field is not accepted.');
  }
  if (!['Savings', 'Checking', 'Business'].includes(raw.type)) invalid('type', 'Choose Savings, Checking or Business.');
  // SGD is the spec's default currency.
  const currency = raw.currency === undefined ? 'SGD' : raw.currency;
  if (!['SGD', 'USD', 'EUR', 'GBP'].includes(currency)) invalid('currency', 'Choose SGD, USD, EUR or GBP.');
  const branchId = typeof raw.branchId === 'string' ? raw.branchId.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9-]{0,31}$/.test(branchId)) invalid('branchId', 'Enter 1–32 letters, digits or hyphens, starting with a letter or digit.');
  const initialDeposit = depositValue(raw.initialDeposit);
  return { type: raw.type, currency, branchId, initialDeposit };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const onboardingFields = ['onboardingJobId', 'agentId', 'objectKey', 'extractedFields', 'confidenceScore', 'client'];

// Path 2 body from Documents Service (service token only). The client fields go
// through validateClientInput unchanged, so both paths share every rule; their
// error details keep the plain field names the review form shows.
function validateOnboardingInput(raw, now = new Date()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Onboarding details are required.');
  for (const field of Object.keys(raw)) {
    if (!onboardingFields.includes(field)) invalid(field, 'This field is not accepted.');
  }
  for (const field of ['onboardingJobId', 'agentId']) {
    if (typeof raw[field] !== 'string' || !UUID.test(raw[field])) invalid(field, 'Provide a UUID.');
  }
  const onboardingJobId = raw.onboardingJobId.toLowerCase();
  // The job's own upload prefix, which only Documents Service issues upload URLs for.
  if (typeof raw.objectKey !== 'string' || !raw.objectKey.startsWith(`onboarding/${onboardingJobId}/`)
      || raw.objectKey.length > 300 || raw.objectKey.includes('..')) {
    invalid('objectKey', 'Provide the onboarding job\'s document key.');
  }
  const extractedFields = raw.extractedFields ?? null;
  if (extractedFields !== null && (typeof extractedFields !== 'object' || Array.isArray(extractedFields))) {
    invalid('extractedFields', 'Provide an object or null.');
  }
  const confidenceScore = raw.confidenceScore ?? null;
  if (confidenceScore !== null && (typeof confidenceScore !== 'number' || !(confidenceScore >= 0 && confidenceScore <= 100))) {
    invalid('confidenceScore', 'Provide a number from 0 to 100, or null.');
  }
  return {
    onboardingJobId, agentId: raw.agentId.toLowerCase(), objectKey: raw.objectKey,
    extractedFields, confidenceScore, input: validateClientInput(raw.client, now)
  };
}

module.exports = {
  choices, editableFields, validateClientInput, validateOnboardingInput, validateClientUpdate, checkClientUpdate,
  validateReason, validateReactivation, validateAccountInput
};
