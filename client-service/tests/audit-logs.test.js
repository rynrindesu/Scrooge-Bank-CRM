'use strict';

// IDT-125: GET /api/admin/clients/audit-logs, the clients.audit_log trail for the Admin Audit page.
// Served by shared.listAuditLogs(), like user-service's /api/users/audit-logs.
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');
const { fakeDb } = require('./fake-db');

// The test admin token's sub is AGENT_A's UUID (see helpers.js).
const ADMIN_ID = AGENT_A;
const PATH = '/api/admin/clients/audit-logs';

const ROW = {
  log_id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001', crud_action: 'Create',
  entity_id: 'cccccccc-cccc-4ccc-8ccc-000000000001', attribute_name: null,
  before_value: null, after_value: '{"source":"ManualUpload"}', agent_id: AGENT_B,
  date_time: new Date('2026-10-20T09:00:00Z')
};

// The route is shared.listAuditLogs() on client-service's pool; @crm/shared tests its SQL.
function auditPool() {
  const state = { queries: [] };
  state.pool = { query: async (text, values) => {
    state.queries.push({ text, values });
    if (text.startsWith('SELECT COUNT(*)')) return { rows: [{ total_items: '1' }] };
    if (text.startsWith('SELECT log_id,')) return { rows: [ROW] };
    if (text.startsWith('INSERT INTO')) return { rows: [{ log_id: 'read-entry' }] };
    throw new Error(`Unexpected query: ${text}`);
  } };
  state.db = { getPool: async () => state.pool };
  return state;
}

test('the audit trail rejects missing tokens, Agents and service tokens', async t => {
  const state = auditPool();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  assert.equal((await call(PATH, null)).status, 401);
  for (const token of ['agentA', 'service']) {
    const result = await call(PATH, token);
    assert.equal(result.status, 403);
    assert.equal(result.body.error.code, 'FORBIDDEN');
  }
  assert.equal(state.queries.length, 0);
});

test('Admins get clients.audit_log through the shared audit-logs handler, and the view is audited', async t => {
  const state = auditPool();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const { status, body } = await call(`${PATH}?pageSize=20&agentId=${AGENT_B}`, 'admin');

  assert.equal(status, 200);
  assert.deepEqual(body, {
    items: [{
      logId: ROW.log_id, crudAction: 'Create', entityId: ROW.entity_id, attributeName: null,
      beforeValue: null, afterValue: '{"source":"ManualUpload"}', agentId: AGENT_B, dateTime: '2026-10-20T09:00:00.000Z'
    }],
    page: 1, pageSize: 20, totalItems: 1
  });
  assert.ok(state.queries[0].values.includes(AGENT_B), 'the agentId filter reaches the query');
  const insert = state.queries.find(query => query.text.startsWith('INSERT INTO'));
  assert.ok(insert.values.includes(ADMIN_ID), 'the Read entry is recorded against the Admin');
});

test('invalid filters are rejected before any query', async t => {
  const state = auditPool();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  for (const query of ['?crudAction=Approve', '?pageSize=500', '?from=yesterday', '?status=Active']) {
    const result = await call(`${PATH}${query}`, 'admin');
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED', query);
  }
  assert.equal(state.queries.length, 0);
});

test('the admin client list is still served at /api/admin/clients', async t => {
  const state = fakeDb(sql => /SELECT COUNT\(\*\) AS total\s+FROM clients\.client/.test(sql)
    ? { rows: [{ total: '0' }] }
    : { rows: [] });
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await call('/api/admin/clients', 'admin');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.items, []);
});
