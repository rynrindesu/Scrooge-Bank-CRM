'use strict';
// Run from the repo root: node --test tests/load/load-tools.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { totp } = require('./aws-tools');
const { WORKLOAD, stableId, clientId, agentClientRange, clientsSql, transactionsSql, userSql } = require('./seed-sql');

const AGENT = '11111111-1111-4111-8111-111111111111';

test('totp matches the RFC 6238 SHA-1 test vectors', () => {
  // The RFC secret "12345678901234567890" in base32, reduced to six digits.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret, 59 * 1000), '287082');
  assert.equal(totp(secret, 1111111109 * 1000), '081804');
  assert.equal(totp(secret, 1234567890 * 1000), '005924');
});

test('the workload matches the report brief', () => {
  const clients = WORKLOAD.agents * WORKLOAD.clientsPerAgent;
  assert.equal(WORKLOAD.agents, 100);
  assert.equal(WORKLOAD.admins, 5);
  assert.equal(clients, 10000);
  assert.equal(clients * WORKLOAD.accountsPerClient, 30000);
  assert.equal(clients * WORKLOAD.accountsPerClient * WORKLOAD.transactionsPerAccount, 1500000);
});

test('agents own separate client ranges that cover every client', () => {
  assert.deepEqual(agentClientRange(1), { first: 1, last: 100 });
  assert.deepEqual(agentClientRange(2), { first: 101, last: 200 });
  assert.deepEqual(agentClientRange(100), { first: 9901, last: 10000 });
});

test('stableId is a UUID built from md5, and clients get different IDs', () => {
  assert.equal(stableId('abc'), '90015098-3cd2-4fb0-d696-3f7d28e17f72');
  assert.notEqual(clientId(1), clientId(2));
});

test('every statement can be re-run without duplicating rows', () => {
  for (const sql of [
    clientsSql({ agentId: AGENT, first: 1, last: 100 }),
    transactionsSql({ first: 1, last: 25 }),
    userSql({ userId: AGENT, username: 'loadtest-agent-1', email: 'loadtest-agent-1@example.invalid', role: 'Agent', number: 1 }),
  ]) assert.match(sql, /ON CONFLICT DO NOTHING/);
});

test('seeded users are Active, because get-tokens.js never runs the first-login activation', () => {
  const sql = userSql({ userId: AGENT, username: 'loadtest-agent-1', email: 'loadtest-agent-1@example.invalid', role: 'Agent', number: 1 });
  assert.match(sql, /role, status, mfa_enabled\)/);
  assert.match(sql, /'Agent', 'Active', true\)/);
});

test('the JMeter write requests pass the real service validators', () => {
  const jmx = fs.readFileSync(path.join(__dirname, 'crm-load.jmx'), 'utf8');
  const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  // Stands in for what JMeter's functions produce at run time.
  const resolve = (text) => JSON.parse(unescape(text)
    .replace(/\$\{__UUID\(\)\}/g, '6f1e4a52-3b1c-4c7e-9a10-2f6d1f0a9b11')
    .replace(/\$\{__Random\(1000000,9999999\)\}/g, '1234567')
    .replace(/\$\{__Random\(1000000000,9999999999\)\}/g, '1234567890'));
  const body = (label) => {
    const start = jmx.indexOf(`testname="${label}"`);
    assert.ok(start >= 0, `${label} is in the plan`);
    return resolve(jmx.slice(start).match(/name="Argument\.value">([^<]+)</)[1]);
  };

  const clients = require('../../client-service/src/clients/validation');
  assert.equal(clients.validateClientInput(body('UC-02: create client with NRIC')).identityType, 'NRIC');
  assert.equal(clients.validateAccountInput(body('UC-02: open account')).type, 'Savings');
  assert.equal(require('../../user-service/src/validation').createInput(body('UC-01: create agent')).role, 'Agent');

  const { validateDocument } = require('../../client-service/src/documents/service');
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures/specimen.pdf'));
  assert.equal(validateDocument({ buffer }).contentType, 'application/pdf');
});

test('values that reach SQL are checked first', () => {
  assert.throws(() => clientsSql({ agentId: "x'; DROP TABLE client; --", first: 1, last: 2 }), /UUID/);
  assert.throws(() => clientsSql({ agentId: AGENT, first: 2, last: 1 }), /range/);
  assert.throws(() => userSql({ userId: AGENT, username: "a'b", email: 'a@example.invalid', role: 'Agent', number: 1 }), /unexpected/);
  assert.throws(() => userSql({ userId: AGENT, username: 'a', email: 'a@example.invalid', role: 'RootAdmin', number: 1 }), /role/);
});
