'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { AGENT_A, auth, serve } = require('./helpers');

test('user status uses the shared 30-second cache and is checked again at expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
  let active = true;
  let checks = 0;
  const unexpected = async () => { throw new Error('Client data must not be accessed'); };
  const call = await serve(t, createApp({
    ...auth,
    checkActive: async () => { checks++; return active; },
    db: { query: unexpected, withTransaction: unexpected },
  }));
  // A malformed ID reaches route validation only after authentication succeeds.
  assert.equal((await call('/api/clients/not-a-uuid')).status, 400);
  assert.equal(checks, 1);
  active = false;
  t.mock.timers.tick(29999);
  assert.equal((await call('/api/clients/not-a-uuid')).status, 400);
  assert.equal(checks, 1, 'the cached result lasts for the shared 30 seconds');
  t.mock.timers.tick(1);
  assert.equal((await call('/api/clients/not-a-uuid')).status, 401);
  assert.equal(checks, 2, 'expiry rechecks status and rejects the disabled account');
});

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
    // Admins may view a single profile (IDT-65) and so may a service (the access check in transaction-service),
    // but neither may use the Agent's own list.
    if (path === '/api/clients') {
      for (const token of ['admin', 'service']) assert.equal((await call(path, token)).status, 403);
    }
  }

  for (const query of [
    'page=0', 'page=-1', 'page=1.5', 'page=', 'page=Infinity',
    'page=1&page=2', 'page=9007199254740992', 'page=9007199254740991&pageSize=100',
    'pageSize=0', 'pageSize=101', 'pageSize=-1', 'pageSize=1.5', 'pageSize=',
    'pageSize=Infinity', 'pageSize=20&pageSize=40', 'limit=20', 'offset=0',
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
  assert.equal((await call('/api/clients', 'admin', 'POST')).status, 403);
  // Service tokens reach Path 2 (onboarding confirm), which still needs a key and a valid body.
  assert.equal((await call('/api/clients', 'service', 'POST')).status, 400);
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

test('list defaults and page-size bounds return the standard pagination envelope', async t => {
  const calls = [];
  const call = await serve(t, createApp({
    ...auth, db: { withTransaction: async fn => fn({ query: async (sql, params) => {
      calls.push(params);
      return {
        rows: /SELECT COUNT\(\*\) AS total\s+FROM clients\.client/.test(sql)
        ? [{ total: '0' }]
        : []
};
    } }) }
  }));
  for (const [query, page, pageSize] of [
    ['', 1, 20], ['?page=3', 3, 20], ['?pageSize=1', 1, 1],
    ['?page=2&pageSize=100', 2, 100]
  ]) {
    calls.length = 0;
    const result = await call(`/api/clients${query}`);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { items: [], page, pageSize, totalItems: 0 });
    assert.deepEqual(calls[0].slice(1), [pageSize, (page - 1) * pageSize]);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], ['Read', 'clients:list', null, null,
      JSON.stringify({ page, pageSize }), AGENT_A]);
  }
});

test('creation routes preserve validation precedence when several request fields are invalid', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected access'); };
  const call = await serve(t, createApp({
    ...auth, db: { query: unexpected, withTransaction: unexpected },
    storage: { ensureUploaded: unexpected }
  }));
  const json = { body: '{}', headers: { 'Content-Type': 'application/json' } };
  const accountPath = '/api/clients/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/accounts';
  const cases = [
    // Client creation validates the key before multipart parsing.
    ['/api/clients?extra=1', {}, 'Idempotency-Key', 'A submission UUID is required.'],
    // Account creation validates query and content type before the key.
    [`${accountPath}?extra=1`, {}, 'query', 'Query parameters are not accepted.'],
    [accountPath, {}, 'payload', 'Submit account details as application/json.'],
    // Once the format and client ID are valid, the key precedes body validation.
    [accountPath, json, 'Idempotency-Key', 'A submission UUID is required.']
  ];
  for (const [path, request, field, issue] of cases) {
    const result = await call(path, 'agentA', 'POST', request);
    assert.equal(result.status, 400);
    assert.deepEqual(result.body.error.details, [{ field, issue }]);
  }
  const invalidId = await call('/api/clients/bad/accounts', 'agentA', 'POST', json);
  assert.equal(invalidId.status, 400);
  assert.equal(invalidId.body.error.message, 'clientId must be a UUID');
  assert.equal(accesses, 0);
});
