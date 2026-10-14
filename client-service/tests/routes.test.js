'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { auth, serve } = require('./helpers');

test('authentication and input errors are rejected before touching client data', async t => {
  let accesses = 0;
  const forbiddenAccess = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({
    ...auth, db: { query: forbiddenAccess, withTransaction: forbiddenAccess }
  }));
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  assert.equal((await call('/health', null)).status, 200);
  for (const path of ['/api/clients', `/api/clients/${id}`]) {
    for (const token of [null, 'tampered', 'disabled']) {
      assert.equal((await call(path, token)).status, 401);
    }
    for (const token of ['admin', 'service']) {
      assert.equal((await call(path, token)).status, 403);
    }
  }

  for (const query of [
    'limit=0', 'limit=101', 'limit=-1', 'limit=1.5', 'limit=',
    'limit=1&limit=2', 'offset=-1', 'offset=1000001', 'offset=Infinity',
    'assignedAgentId=someone-else', 'createdBy=someone-else'
  ]) {
    const result = await call(`/api/clients?${query}`);
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
  }
  assert.equal((await call('/api/clients/not-a-uuid')).status, 400);
  assert.equal((await call('/api/clients', 'agentA', 'POST')).status, 400);
  for (const token of [null, 'tampered', 'disabled']) {
    assert.equal((await call('/api/clients', token, 'POST')).status, 401);
  }
  for (const token of ['admin', 'service']) {
    assert.equal((await call('/api/clients', token, 'POST')).status, 403);
  }
  assert.equal(accesses, 0);
});

test('a submission without an identity document returns 400 before storage or database access', async t => {
  const { randomUUID } = require('node:crypto');
  const { form, input } = require('./creation-fixtures');
  let accesses = 0;
  const forbiddenAccess = async () => { accesses++; throw new Error('Unexpected access'); };
  const call = await serve(t, createApp({
    ...auth, db: { query: forbiddenAccess, withTransaction: forbiddenAccess },
    storage: { ensureUploaded: forbiddenAccess }
  }));
  const result = await call('/api/clients', 'agentA', 'POST', {
    body: form(input(), null), headers: { 'Idempotency-Key': randomUUID() }
  });
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, 'VALIDATION_FAILED');
  assert.deepEqual(result.body.error.details, [{ field: 'document', issue: 'Select an identity document.' }]);
  assert.equal(accesses, 0);
});
