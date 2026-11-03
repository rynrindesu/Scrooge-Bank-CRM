'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { validateAccountInput } = require('../src/clients/validation');
const { createApp } = require('../src/app');
const { auth, serve } = require('./helpers');
const valid = { type: 'Savings', currency: 'SGD', branchId: 'BR-012', initialDeposit: '0.00' };

test('account input normalizes branch IDs and rejects invalid or caller-controlled fields', () => {
  assert.deepEqual(validateAccountInput({ ...valid, branchId: ' br-012 ' }), valid);
  for (const raw of [null, [], {}, { ...valid, type: 'Other' }, { ...valid, currency: 'XXX' },
    { ...valid, branchId: '' }, { ...valid, branchId: 'a'.repeat(33) }, { ...valid, branchId: 'BR\n012' },
    { ...valid, status: 'Active' }, { ...valid, createdBy: randomUUID() },
    { ...valid, clientId: randomUUID() }, { ...valid, initialDeposit: 100 },
    { ...valid, initialDeposit: undefined }, { ...valid, initialDeposit: '' }, { ...valid, initialDeposit: '-1.00' },
    { ...valid, initialDeposit: '1.005' }, { ...valid, initialDeposit: '1e3' }, { ...valid, initialDeposit: '12345678901234.00' },
    { ...valid, balance: '0.00' }]) {
    assert.throws(() => validateAccountInput(raw), { code: 'VALIDATION_FAILED' });
  }
});

test('initial deposits are decimal strings normalized to 2 dp, and currency defaults to SGD', () => {
  for (const [deposit, expected] of [['0', '0.00'], ['0.5', '0.50'], [' 1500 ', '1500.00'], ['007.10', '7.10'],
    ['9999999999999.99', '9999999999999.99']]) {
    assert.equal(validateAccountInput({ ...valid, initialDeposit: deposit }).initialDeposit, expected);
  }
  const { currency, ...withoutCurrency } = valid;
  assert.equal(currency, 'SGD');
  assert.equal(validateAccountInput(withoutCurrency).currency, 'SGD');
});

test('account routes enforce authentication, roles, IDs, request format and retry keys before data access', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const path = `/api/clients/${randomUUID()}/accounts`;
  const request = { body: JSON.stringify(valid), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } };
  for (const method of ['GET', 'POST']) {
    for (const token of [null, 'tampered', 'disabled']) assert.equal((await call(path, token, method, method === 'POST' ? request : {})).status, 401);
    // Admins and services may read accounts (GET reaches the database), but never create them.
    for (const token of method === 'POST' ? ['admin', 'service'] : []) assert.equal((await call(path, token, method, method === 'POST' ? request : {})).status, 403);
    assert.equal((await call('/api/clients/bad/accounts', 'agentA', method, method === 'POST' ? request : {})).status, 400);
    assert.equal((await call(`${path}?clientId=other`, 'agentA', method, method === 'POST' ? request : {})).status, 400);
  }
  assert.equal((await call(path, 'agentA', 'POST')).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, body: '{bad' })).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, body: JSON.stringify({ ...valid, status: 'Active' }) })).status, 400);
  assert.equal(accesses, 0);
});
