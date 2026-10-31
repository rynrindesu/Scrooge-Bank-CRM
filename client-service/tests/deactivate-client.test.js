'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { AGENT_A, auth, serve } = require('./helpers');
const { fakeDb, applyUpdate } = require('./fake-db');
const { CLIENT_ID, storedClient } = require('./client-fixtures');

const path = `/api/clients/${CLIENT_ID}/deactivate`;
const json = { 'Content-Type': 'application/json' };

// One stored client table. The agent list honours the query's own status filter,
// so a deactivated client only disappears if the list SQL filters it out.
function clientTable(rows = [storedClient()]) {
  return fakeDb((sql, params) => {
    if (sql.includes('FOR UPDATE')) {
      const row = rows.find(client => client.clientId === params[0] && client.assignedAgentId === params[1]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (sql.startsWith('UPDATE clients.client')) {
      const index = rows.findIndex(client => client.clientId === params[0]);
      rows[index] = { ...applyUpdate(rows[index], sql, params), status: 'Deactivated' };
      return { rows: [{ ...rows[index] }] };
    }
    if (sql.includes('FROM clients.client')) {
      const visible = rows.filter(client => client.assignedAgentId === params[0]
        && (!/status = 'Active'/.test(sql) || client.status === 'Active'));
      if (/SELECT COUNT\(\*\) AS total\s+FROM clients\.client/.test(sql)) {
        return { rows: [{ total: String(visible.length) }] };
}

return { rows: visible.map(client => ({ ...client, accountCount: 0 })) };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
}

function deactivate(call, body, token = 'agentA', headers = json) {
  return call(path, token, 'PUT', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });
}

test('deactivation keeps the client, records the reason and audits status and reason', async t => {
  const state = clientTable();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await deactivate(call, { reason: '  Client moved overseas.  ' });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'Deactivated');
  assert.equal(result.body.deactivationReason, 'Client moved overseas.');
  assert.ok(!state.queries.some(query => /DELETE/i.test(query.sql)));
  assert.deepEqual(state.audits, [
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'status',
      beforeValue: 'Active', afterValue: 'Deactivated', agentId: AGENT_A },
    { crudAction: 'Update', entityId: CLIENT_ID, attributeName: 'deactivationReason',
      beforeValue: null, afterValue: 'Client moved overseas.', agentId: AGENT_A }
  ]);
});

test('a deactivated client disappears from the agent\'s list', async t => {
  const other = storedClient({ clientId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'other@example.test' });
  const state = clientTable([storedClient(), other]);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  assert.equal((await call('/api/clients')).body.totalItems, 2);
  assert.equal((await deactivate(call, { reason: 'Closed relationship' })).status, 200);
  const list = await call('/api/clients');
  assert.equal(list.body.totalItems, 1);
  assert.deepEqual(list.body.items.map(client => client.clientId), [other.clientId]);
});

test('deactivation rejects missing tokens and non-Agent callers before touching data', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const token of [null, 'tampered', 'disabled']) assert.equal((await deactivate(call, { reason: 'x' }, token)).status, 401);
  for (const token of ['admin', 'service']) assert.equal((await deactivate(call, { reason: 'x' }, token)).status, 403);
  assert.equal(accesses, 0);
});

test('another agent\'s client returns 404 and stays active', async t => {
  const rows = [storedClient({ assignedAgentId: '22222222-2222-4222-8222-222222222222' })];
  const state = clientTable(rows);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await deactivate(call, { reason: 'Not mine' });
  assert.equal(result.status, 404);
  assert.equal(rows[0].status, 'Active');
  assert.equal(state.audits.length, 0);
});

test('the reason is required, trimmed, at most 500 characters and the only field', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const [body, field, issue] of [
    [{}, 'reason', 'A reason is required.'],
    [{ reason: '' }, 'reason', 'A reason is required.'],
    [{ reason: '   ' }, 'reason', 'A reason is required.'],
    [{ reason: 42 }, 'reason', 'A reason is required.'],
    [{ reason: 'x'.repeat(501) }, 'reason', 'Enter a reason of 500 characters or fewer.'],
    [{ reason: 'bad\u0000reason' }, 'reason', 'Remove control characters from the reason.'],
    [{ reason: 'ok', status: 'Active' }, 'status', 'This field is not accepted.'],
    ['[]', 'reason', 'A reason is required.']
  ]) {
    const result = await deactivate(call, body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
    assert.deepEqual(result.body.error.details, [{ field, issue }]);
  }
  assert.equal((await deactivate(call, 'reason=x', 'agentA', { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await call('/api/clients/not-a-uuid/deactivate', 'agentA', 'PUT', { body: '{"reason":"x"}', headers: json })).status, 400);
  assert.equal(accesses, 0);
});

test('a reason of exactly 500 characters with line breaks is accepted', async t => {
  const state = clientTable();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const reason = `${'x'.repeat(249)}\r\n${'y'.repeat(249)}`;
  const result = await deactivate(call, { reason });
  assert.equal(result.status, 200);
  assert.equal(result.body.deactivationReason, reason);
});

test('an already deactivated client returns 409 INVALID_STATE without new audit rows', async t => {
  const state = clientTable([storedClient({ status: 'Deactivated', deactivationReason: 'Earlier' })]);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await deactivate(call, { reason: 'Again' });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'INVALID_STATE');
  assert.equal(state.audits.length, 0);
});
