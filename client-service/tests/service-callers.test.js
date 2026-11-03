'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
/**
 * Internal service-token profile and account reads:
 *   - a service has no assigned Agent to check, so it reads any client, like an Admin
 *   - profile and account reads create no audit entry; direct Agent/Admin reads remain audited
 *   - routes not explicitly allowed, and other methods on these paths, refuse a service token
 *     before any data is touched
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { auth, serve, AGENT_A, AGENT_B } = require('./helpers');
const { fakeDb } = require('./fake-db');
const { storedClient } = require('./client-fixtures');

test('a service reads any client\'s profile, including the assigned Agent, without an audit entry', async t => {
  const other = storedClient({ assignedAgentId: AGENT_B });
  const state = fakeDb((sql, params) => {
    assert.doesNotMatch(sql, /assigned_agent_id = \$2/, 'a service has no Agent to filter by');
    return { rows: params[0] === other.clientId ? [other] : [] };
  });
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await call(`/api/clients/${other.clientId}`, 'service');
  assert.equal(result.status, 200);
  assert.equal(result.body.clientId, other.clientId);
  assert.equal(result.body.assignedAgentId, AGENT_B, 'the reply carries the assigned Agent, which is what the access check compares');
  assert.deepEqual(state.audits, []);

  assert.equal((await call(`/api/clients/${randomUUID()}`, 'service')).status, 404);
  assert.equal(state.audits.length, 0, 'an unknown client leaves no audit entry');
});

test('Agent and Admin profile reads remain audited and cannot opt out through a query parameter', async t => {
  const client = storedClient();
  const state = fakeDb((sql, params) => ({ rows: params[0] === client.clientId ? [client] : [] }));
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  for (const token of ['agentA', 'admin']) {
    const before = state.audits.length;
    const result = await call(`/api/clients/${client.clientId}?auditRead=false`, token);
    assert.equal(result.status, 200);
    assert.deepEqual(state.audits.slice(before).map(a => [a.crudAction, a.entityId, a.agentId]),
      [['Read', client.clientId, AGENT_A]]);
  }
});

test('a service reads any client\'s accounts without an assigned Agent or an audit entry', async t => {
  const other = storedClient({ assignedAgentId: AGENT_B });
  const state = fakeDb((sql, params) => {
    assert.doesNotMatch(sql, /assigned_agent_id/, 'a service has no Agent to filter by');
    if (sql.includes('FROM clients.client')) return params[0] === other.clientId ? { rows: [{ client_id: other.clientId }], rowCount: 1 } : { rows: [], rowCount: 0 };
    return { rows: [] };
  });
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await call(`/api/clients/${other.clientId}/accounts`, 'service');
  assert.equal(result.status, 200);
  assert.deepEqual(state.audits, []);

  assert.equal((await call(`/api/clients/${randomUUID()}/accounts`, 'service')).status, 404);
  assert.deepEqual(state.audits, [], 'an unknown client leaves no audit entry');
});

test('Agent and Admin account reads remain audited and cannot opt out through the request', async t => {
  const client = storedClient({ assignedAgentId: AGENT_A });
  const state = fakeDb(sql => (sql.includes('FROM clients.client')
    ? { rows: [{ ...client, client_id: client.clientId }], rowCount: 1 }
    : { rows: [] }));
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  for (const token of ['agentA', 'admin']) {
    const before = state.audits.length;
    const result = await call(`/api/clients/${client.clientId}/accounts`, token);
    assert.equal(result.status, 200);
    assert.deepEqual(state.audits.slice(before).map(a => [a.crudAction, a.entityId, a.agentId, a.afterValue]),
      [['Read', client.clientId, AGENT_A, JSON.stringify({ entityType: 'AccountList' })]]);
  }
  assert.equal((await call(`/api/clients/${client.clientId}/accounts?auditRead=false`, 'agentA')).status, 400);
});

test('a malformed client id is 400 for a service, before the database is touched', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  assert.equal((await call('/api/clients/not-a-uuid', 'service')).status, 400);
  assert.equal(accesses, 0);
});

test('a service is refused everywhere else: other routes, other methods on the same path, with no data touched', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const id = randomUUID();
  const json = { body: '{}', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } };
  const refused = [
    ['/api/clients', 'GET'],
    [`/api/clients/${id}`, 'PUT'],
    [`/api/clients/${id}/deactivate`, 'PUT'],
    [`/api/clients/${id}/accounts`, 'POST'],
    [`/api/accounts/${id}/close`, 'PUT'],
    ['/api/admin/clients', 'GET'],
  ];
  for (const [path, method] of refused) {
    assert.equal((await call(path, 'service', method, method === 'GET' ? {} : json)).status, 403, `${method} ${path}`);
  }
  // POST /api/clients is the other service route (Path 2, onboarding confirm): an empty body
  // fails its validation (400), not the service check, still before any data is touched.
  assert.equal((await call('/api/clients', 'service', 'POST', json)).status, 400);
  assert.equal(accesses, 0);
});

test('an Agent still sees only their own client, and a token that is neither a user nor a listed service is refused', async t => {
  const other = storedClient({ assignedAgentId: AGENT_B });
  const state = fakeDb((sql, params) => {
    assert.match(sql, /assigned_agent_id = \$2/, 'an Agent is still filtered by assignment');
    return { rows: [] };
  });
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  assert.equal((await call(`/api/clients/${other.clientId}`, 'agentA')).status, 404);
  assert.equal((await call(`/api/clients/${other.clientId}`, null)).status, 401);
  assert.equal((await call(`/api/clients/${other.clientId}`, 'tampered')).status, 401);
});
