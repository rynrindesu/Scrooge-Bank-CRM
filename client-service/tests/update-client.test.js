'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { validateClientUpdate } = require('../src/clients/validation');
const { maskAuditValue } = require('../src/clients/audit-mask');
const { AGENT_A, auth, serve } = require('./helpers');
const { fakeDb, applyUpdate } = require('./fake-db');
const { CLIENT_ID, storedClient } = require('./client-fixtures');

const path = `/api/clients/${CLIENT_ID}`;
const now = new Date('2026-10-13T12:00:00Z');

// Answers the update's locked read and UPDATE like PostgreSQL would for one client row.
function clientDb(row = storedClient(), { failUpdate } = {}) {
  return fakeDb((sql, params) => {
    if (sql.includes('FOR UPDATE')) {
      return { rows: row && params[0] === row.clientId && params[1] === row.assignedAgentId ? [{ ...row }] : [] };
    }
    if (sql.startsWith('UPDATE clients.client')) {
      if (failUpdate) throw failUpdate;
      return { rows: [applyUpdate(row, sql, params)] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
}

function put(call, body, token = 'agentA', headers = { 'Content-Type': 'application/json' }) {
  return call(path, token, 'PUT', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });
}

test('update changes only the submitted fields and audits each changed field with masked personal values', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, {
    email: 'New@Example.TEST', fullName: 'Example Client', employmentStatus: 'Employed',
    occupation: 'Engineer', employerName: 'Example Pte Ltd', annualIncomeBracket: 'SGD 50,000–74,999'
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.email, 'new@example.test');
  assert.equal(result.body.fullName, 'EXAMPLE CLIENT', 'names are compared and stored in capitals');
  assert.equal(result.body.employmentStatus, 'Employed');
  assert.equal(result.body.phoneNumber, '+6591112222');

  const update = state.queries.find(query => query.sql.startsWith('UPDATE'));
  assert.doesNotMatch(update.sql.split('WHERE')[0], /full_name/, 'unchanged values are not rewritten');
  assert.deepEqual(state.audits, [
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'email',
      beforeValue: 'o***@example.test', afterValue: 'n***@example.test', agentId: AGENT_A },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'employmentStatus',
      beforeValue: 'Student', afterValue: 'Employed', agentId: AGENT_A },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'occupation',
      beforeValue: null, afterValue: 'Engineer', agentId: AGENT_A },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'employerName',
      beforeValue: null, afterValue: 'Example Pte Ltd', agentId: AGENT_A },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'annualIncomeBracket',
      beforeValue: 'Below SGD 30,000', afterValue: 'SGD 50,000–74,999', agentId: AGENT_A }
  ]);
  assert.equal(state.committed, 1);
});

test('an updated 8-digit Singapore number is stored with +65', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { phoneNumber: '9888 7777' });
  assert.equal(result.status, 200);
  assert.equal(result.body.phoneNumber, '+6598887777');
});

test('a renamed client is stored in capitals and the audit shows the stored name', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { fullName: 'Example Renamed' });
  assert.equal(result.status, 200);
  assert.equal(result.body.fullName, 'EXAMPLE RENAMED');
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].attributeName, 'fullName');
});

test('a masked value that looks unchanged still gets its own audit row', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  // Same first letter and domain, so both masks are "o***@example.test".
  assert.equal((await put(call, { email: 'other@example.test' })).status, 200);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].attributeName, 'email');
});

test('an update with no real change returns the client and writes no audit rows', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { email: 'OLD@example.test', phoneNumber: '+65 9111-2222', occupation: '' });
  assert.equal(result.status, 200);
  assert.equal(result.body.clientId, CLIENT_ID);
  assert.equal(state.audits.length, 0);
  assert.ok(!state.queries.some(query => query.sql.startsWith('UPDATE')));
});

test('update rejects missing tokens and non-Agent callers before touching data', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const token of [null, 'tampered', 'disabled']) assert.equal((await put(call, { city: 'Jurong' }, token)).status, 401);
  for (const token of ['admin', 'service']) assert.equal((await put(call, { city: 'Jurong' }, token)).status, 403);
  assert.equal(accesses, 0);
});

test('another agent\'s client returns 404 without revealing it or writing audits', async t => {
  const state = clientDb(storedClient({ assignedAgentId: '22222222-2222-4222-8222-222222222222' }));
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { city: 'Jurong' });
  assert.equal(result.status, 404);
  assert.equal(result.body.error.code, 'NOT_FOUND');
  assert.equal(state.audits.length, 0);
});

test('update validates fields, read-only attributes and request format before the database', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const cases = [
    [{ clientId: CLIENT_ID }, 'clientId', 'This field cannot be changed.'],
    [{ assignedAgentId: AGENT_A }, 'assignedAgentId', 'This field cannot be changed.'],
    [{ status: 'Deactivated' }, 'status', 'This field cannot be changed.'],
    [{ verificationStatus: 'Verified' }, 'verificationStatus', 'This field cannot be changed.'],
    [{ identityNumber: 'S7654321A' }, 'identityNumber', 'This field cannot be changed.'],
    [{ createdAt: '2026-01-01T00:00:00Z' }, 'createdAt', 'This field cannot be changed.'],
    [{ updatedAt: '2026-01-01T00:00:00Z' }, 'updatedAt', 'This field cannot be changed.'],
    [{ favouriteColour: 'Blue' }, 'favouriteColour', 'This field is not accepted.'],
    [{}, 'payload', 'Provide at least one field to update.'],
    [{ email: 'not-an-email' }, 'email', 'Enter a valid email address.'],
    [{ phoneNumber: '6591112222' }, 'phoneNumber', 'Use +country code and 10–15 digits.'],
    [{ gender: 'Unknown' }, 'gender', 'Choose one of the listed options.'],
    [{ dateOfBirth: '2020-01-01' }, 'dateOfBirth', 'Client must be between 18 and 100 years old.'],
    [{ fullName: '' }, 'fullName', 'Enter 1–200 characters without control characters.'],
    [{ city: null }, 'city', 'Enter a text value.']
  ];
  for (const [body, field, issue] of cases) {
    const result = await put(call, body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
    assert.deepEqual(result.body.error.details, [{ field, issue }], JSON.stringify(body));
  }
  assert.equal((await put(call, '[]')).status, 400);
  assert.equal((await put(call, 'city=Jurong', 'agentA', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 400);
  assert.equal((await call(`${path}?x=1`, 'agentA', 'PUT', { body: '{"city":"Jurong"}', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await call('/api/clients/not-a-uuid', 'agentA', 'PUT', { body: '{"city":"Jurong"}', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal(accesses, 0);
});

test('cross-field rules are checked against the stored client', async t => {
  for (const [body, field] of [
    [{ employmentStatus: 'Employed' }, 'occupation'],
    [{ employmentStatus: 'Self-Employed', occupation: 'Baker' }, 'employerName'],
    [{ postalCode: '12345' }, 'postalCode'],
    [{ country: 'Malaysia' }, 'postalCode']
  ]) {
    const state = clientDb();
    const call = await serve(t, createApp({ ...auth, db: state.db }));
    const result = await put(call, body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.equal(result.body.error.details[0].field, field);
    assert.equal(state.audits.length, 0);
  }
  // Nationality cannot be cleared, for a passport client or any other.
  const passport = clientDb(storedClient({ identityType: 'Passport', identityNumber: 'A1234567', nationality: 'Sweden' }));
  const call = await serve(t, createApp({ ...auth, db: passport.db }));
  assert.equal((await put(call, { nationality: '' })).body.error.details[0].field, 'nationality');
});

test('country updates store the standard name and reject values not on the list', async t => {
  const state = clientDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { nationality: 'sgp', countryOfBirth: 'MALAYSIAN' });
  assert.equal(result.status, 200);
  assert.equal(result.body.nationality, 'Singapore');
  assert.equal(result.body.countryOfBirth, 'Malaysia');
  const rejected = await put(call, { country: 'Utopia' });
  assert.equal(rejected.status, 400);
  assert.deepEqual(rejected.body.error.details, [{ field: 'country', issue: 'Choose a country from the list.' }]);
});

test('a client saved before the country list keeps its postal-code rule', async t => {
  // An older spelling of the stored country still selects that country's postal format.
  const state = clientDb(storedClient({ country: 'SG' }));
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  assert.equal((await put(call, { postalCode: '654321' })).status, 200);
  assert.equal((await put(call, { postalCode: '12345' })).body.error.details[0].field, 'postalCode');
});

test('a deactivated client returns 409 INVALID_STATE', async t => {
  const state = clientDb(storedClient({ status: 'Deactivated' }));
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { city: 'Jurong' });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'INVALID_STATE');
  assert.equal(state.audits.length, 0);
});

test('an email or phone clash returns the same DUPLICATE message as creation', async t => {
  const clash = Object.assign(new Error('duplicate key value'), { code: '23505', constraint: 'client_phone_number_unique' });
  const state = clientDb(storedClient(), { failUpdate: clash });
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await put(call, { phoneNumber: '+6598887777' });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'DUPLICATE');
  assert.equal(result.body.error.message, 'A client already uses this email address or phone number.');
  assert.equal(state.committed, 0);
});

test('unexpected database errors do not leak their details', async t => {
  const failure = new Error('Failing row contains (Example Client, S1234567D)');
  const call = await serve(t, createApp({ ...auth, db: clientDb(storedClient(), { failUpdate: failure }).db }));
  const result = await put(call, { city: 'Jurong' });
  assert.equal(result.status, 503);
  assert.doesNotMatch(JSON.stringify(result.body), /S1234567D|Example Client/);
});

test('update validation keeps only submitted fields and normalizes them like creation', () => {
  assert.deepEqual(validateClientUpdate({ email: ' A@B.TEST ', occupation: '' }, now), { email: 'a@b.test', occupation: null });
});

test('audit masks hide personal values and leave other values readable', () => {
  assert.equal(maskAuditValue('fullName', 'Example Client'), 'E***');
  assert.equal(maskAuditValue('dateOfBirth', '1990-01-02'), '****-**-**');
  assert.equal(maskAuditValue('phoneNumber', '+6591112222'), '***2222');
  assert.equal(maskAuditValue('address', '123 Example Road'), '1***');
  assert.equal(maskAuditValue('postalCode', '123456'), '***');
  assert.equal(maskAuditValue('email', 'person@example.test'), 'p***@example.test');
  assert.equal(maskAuditValue('email', null), null);
  assert.equal(maskAuditValue('annualIncomeBracket', 'Below SGD 30,000'), 'Below SGD 30,000');
});
