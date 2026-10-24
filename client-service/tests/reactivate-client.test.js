'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
process.env.USER_SERVICE_URL = 'http://users.test/';
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');
const { fakeDb, applyUpdate } = require('./fake-db');
const { CLIENT_ID, storedClient } = require('./client-fixtures');

const ADMIN = AGENT_A;
const path = `/api/clients/${CLIENT_ID}/reactivate`;
const json = { 'Content-Type': 'application/json' };
const deactivated = (overrides = {}) =>
  storedClient({ status: 'Deactivated', deactivationReason: 'Client moved overseas.', ...overrides });

function clientTable(rows = [deactivated()]) {
  return fakeDb((sql, params) => {
    if (sql.startsWith('SET LOCAL')) return;
    if (sql.includes('FOR UPDATE')) {
      const row = rows.find(client => client.clientId === params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (sql.startsWith('UPDATE clients.client')) {
      const index = rows.findIndex(client => client.clientId === params[0]);
      rows[index] = { ...applyUpdate(rows[index], sql, params), status: 'Active', deactivationReason: null };
      return { rows: [{ ...rows[index] }] };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
}

// user-service's service-token view of each user.
function userService(users = {
  [AGENT_A]: { role: 'Agent', status: 'Active' },
  [AGENT_B]: { role: 'Agent', status: 'Active' }
}) {
  const calls = [];
  const callService = async (url, options) => {
    calls.push({ url, options });
    const user = users[url.split('/').pop()];
    if (!user) throw new shared.AppError('NOT_FOUND', 'User not found');
    return { status: 200, data: { authSyncPending: false, ...user } };
  };
  return { calls, callService };
}

async function setup(t, { rows, users } = {}) {
  const state = clientTable(rows);
  const service = userService(users);
  const call = await serve(t, createApp({ ...auth, db: state.db, callService: service.callService }));
  return { state, service, call };
}

function reactivate(call, body, token = 'admin', headers = json) {
  return call(path, token, 'PUT', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });
}

test('an Admin reactivates a client with the previous agent and the reason is audited', async t => {
  const { state, service, call } = await setup(t);
  const result = await reactivate(call, { reason: '  Client returned to Singapore.  ' });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'Active');
  assert.equal(result.body.assignedAgentId, AGENT_A);
  assert.equal(result.body.deactivationReason, null);
  assert.deepEqual(service.calls.map(c => c.url), [`http://users.test/api/users/${AGENT_A}`]);
  assert.deepEqual(state.audits, [
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'status',
      beforeValue: 'Deactivated', afterValue: 'Active', agentId: ADMIN },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'deactivationReason',
      beforeValue: 'Client moved overseas.', afterValue: null, agentId: ADMIN },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'reactivationReason',
      beforeValue: null, afterValue: 'Client returned to Singapore.', agentId: ADMIN }
  ]);
  // Accounts are left as they are.
  assert.ok(!state.queries.some(query => /clients\.account/.test(query.sql)));
  assert.ok(!state.queries.some(query => /DELETE/i.test(query.sql)));
});

test('an Admin may assign a different active Agent, which is audited', async t => {
  const { state, service, call } = await setup(t);
  const result = await reactivate(call, { reason: 'Returning client', assignedAgentId: AGENT_B.toUpperCase() });
  assert.equal(result.status, 200);
  assert.equal(result.body.assignedAgentId, AGENT_B);
  assert.deepEqual(service.calls.map(c => c.url), [`http://users.test/api/users/${AGENT_B}`]);
  assert.deepEqual(state.audits.find(row => row.attributeName === 'assignedAgentId'), {
    crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'assignedAgentId',
    beforeValue: AGENT_A, afterValue: AGENT_B, agentId: ADMIN
  });
});

test('reactivation rejects missing tokens, Agents and services before touching data', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected }, callService: unexpected }));
  for (const token of [null, 'tampered', 'disabled']) assert.equal((await reactivate(call, { reason: 'x' }, token)).status, 401);
  for (const token of ['agentA', 'service']) assert.equal((await reactivate(call, { reason: 'x' }, token)).status, 403);
  assert.equal(accesses, 0);
});

test('an active client returns 409 INVALID_STATE without checking the agent or auditing', async t => {
  const { state, service, call } = await setup(t, { rows: [storedClient()] });
  const result = await reactivate(call, { reason: 'Again' });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'INVALID_STATE');
  assert.equal(service.calls.length, 0);
  assert.equal(state.audits.length, 0);
});

test('a missing client returns 404', async t => {
  const { state, call } = await setup(t, { rows: [] });
  const result = await reactivate(call, { reason: 'Returning' });
  assert.equal(result.status, 404);
  assert.equal(state.audits.length, 0);
});

test('a chosen user who is not an active Agent is rejected and the client stays deactivated', async t => {
  const other = '44444444-4444-4444-8444-444444444444';
  for (const user of [
    { role: 'Agent', status: 'Disabled' },
    { role: 'Admin', status: 'Active' },
    { role: 'Agent', status: 'Active', authSyncPending: true },
    undefined
  ]) {
    const rows = [deactivated()];
    const { state, call } = await setup(t, { rows, users: user ? { [other]: user } : {} });
    const result = await reactivate(call, { reason: 'Returning', assignedAgentId: other });
    assert.equal(result.status, 400, JSON.stringify(user));
    assert.deepEqual(result.body.error.details, [{ field: 'assignedAgentId', issue: 'Choose an active Agent.' }]);
    assert.equal(rows[0].status, 'Deactivated');
    assert.equal(state.audits.length, 0);
  }
});

test('a previous agent who is no longer active must be replaced', async t => {
  const { state, call } = await setup(t, { users: { [AGENT_A]: { role: 'Agent', status: 'Disabled' } } });
  const result = await reactivate(call, { reason: 'Returning' });
  assert.equal(result.status, 400);
  assert.deepEqual(result.body.error.details, [{
    field: 'assignedAgentId', issue: 'The previous agent is no longer active. Choose an active Agent.'
  }]);
  assert.equal(state.audits.length, 0);
});

test('user-service being unavailable returns 503 and nothing changes', async t => {
  const rows = [deactivated()];
  const state = clientTable(rows);
  const callService = async () => { throw new shared.AppError('DEPENDENCY_UNAVAILABLE'); };
  const call = await serve(t, createApp({ ...auth, db: state.db, callService }));
  const result = await reactivate(call, { reason: 'Returning' });
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'DEPENDENCY_UNAVAILABLE');
  assert.equal(rows[0].status, 'Deactivated');
  assert.equal(state.audits.length, 0);
});

test('the body needs a valid reason, an optional agent UUID and no other fields', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected }, callService: unexpected }));
  for (const [body, field, issue] of [
    [{}, 'reason', 'A reason is required.'],
    [{ reason: '   ' }, 'reason', 'A reason is required.'],
    [{ assignedAgentId: AGENT_B }, 'reason', 'A reason is required.'],
    [{ reason: 'x'.repeat(501) }, 'reason', 'Enter a reason of 500 characters or fewer.'],
    [{ reason: 'ok', assignedAgentId: 'not-a-uuid' }, 'assignedAgentId', 'Choose an agent by their user ID.'],
    [{ reason: 'ok', assignedAgentId: null }, 'assignedAgentId', 'Choose an agent by their user ID.'],
    [{ reason: 'ok', status: 'Active' }, 'status', 'This field is not accepted.'],
    ['[]', 'reason', 'A reason is required.']
  ]) {
    const result = await reactivate(call, body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
    assert.deepEqual(result.body.error.details, [{ field, issue }]);
  }
  assert.equal((await reactivate(call, 'reason=x', 'admin', { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await call('/api/clients/not-a-uuid/reactivate', 'admin', 'PUT', { body: '{"reason":"x"}', headers: json })).status, 400);
  assert.equal(accesses, 0);
});
