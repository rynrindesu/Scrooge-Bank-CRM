'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { validateAccountInput } = require('../src/clients/validation');
const { createApp } = require('../src/app');
const { auth, serve } = require('./helpers');
const valid = { type: 'Savings', currency: 'SGD', branchId: 'BR-012' };

test('account input normalizes branch IDs and rejects invalid or caller-controlled fields', () => {
  assert.deepEqual(validateAccountInput({ ...valid, branchId: ' br-012 ' }), valid);
  for (const raw of [null, [], {}, { ...valid, type: 'Other' }, { ...valid, currency: 'XXX' },
    { ...valid, branchId: '' }, { ...valid, branchId: 'a'.repeat(33) }, { ...valid, branchId: 'BR\n012' },
    { ...valid, status: 'Active' }, { ...valid, createdBy: randomUUID() },
    { ...valid, clientId: randomUUID() }, { ...valid, initialDeposit: 100 }]) {
    assert.throws(() => validateAccountInput(raw), { code: 'VALIDATION_FAILED' });
  }
});

test('account routes enforce authentication, roles, IDs, request format and retry keys before data access', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const path = `/api/clients/${randomUUID()}/accounts`;
  const request = { body: JSON.stringify(valid), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } };
  for (const method of ['GET', 'POST']) {
    for (const token of [null, 'tampered', 'disabled']) assert.equal((await call(path, token, method, method === 'POST' ? request : {})).status, 401);
    for (const token of ['admin', 'service']) assert.equal((await call(path, token, method, method === 'POST' ? request : {})).status, 403);
    assert.equal((await call('/api/clients/bad/accounts', 'agentA', method, method === 'POST' ? request : {})).status, 400);
    assert.equal((await call(`${path}?clientId=other`, 'agentA', method, method === 'POST' ? request : {})).status, 400);
  }
  assert.equal((await call(path, 'agentA', 'POST')).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, body: '{bad' })).status, 400);
  assert.equal((await call(path, 'agentA', 'POST', { ...request, body: JSON.stringify({ ...valid, status: 'Active' }) })).status, 400);
  assert.equal(accesses, 0);
});
