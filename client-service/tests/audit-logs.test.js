'use strict';

// IDT-125: GET /api/admin/clients/audit-logs, the clients.audit_log trail for the Admin Audit page.
// Same contract as user-service's /api/users/audit-logs; documents-service has the real-Postgres tests of the SQL.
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

const logRow = n => ({
  log_id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
  crud_action: 'Create', entity_id: `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`, agent_id: AGENT_B,
  attribute_name: null, before_value: null, after_value: '{"source":"ManualUpload"}',
  timestamp: `2026-10-20T09:00:0${9 - n}.000001Z`
});

function auditDb(rows) {
  return fakeDb(sql => {
    if (!sql.includes('FROM clients.audit_log')) throw new Error(`Unexpected query: ${sql}`);
    return { rows };
  });
}

test('the audit trail rejects missing tokens, Agents and service tokens', async t => {
  const state = auditDb([]);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  assert.equal((await call(PATH, null)).status, 401);
  for (const token of ['agentA', 'service']) {
    const result = await call(PATH, token);
    assert.equal(result.status, 403);
    assert.equal(result.body.error.code, 'FORBIDDEN');
  }
  assert.equal(state.queries.length, 0);
});

test('Admins get clients.audit_log newest first, and the view is audited in the same transaction', async t => {
  const state = auditDb([logRow(0), logRow(1), logRow(2)]);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const { status, body } = await call(`${PATH}?pageSize=2&actorId=${AGENT_B}`, 'admin');

  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['items', 'nextCursor', 'pageSize']);
  assert.equal(body.pageSize, 2);
  assert.deepEqual(body.items.map(item => item.logId), [logRow(0).log_id, logRow(1).log_id]);
  assert.deepEqual(body.items[0], {
    logId: logRow(0).log_id, action: 'Create', timestamp: logRow(0).timestamp, actorId: AGENT_B, actorName: null,
    targetId: logRow(0).entity_id, targetName: null, attributeName: null, beforeValue: null,
    afterValue: '{"source":"ManualUpload"}'
  });
  assert.ok(body.nextCursor, 'a third row means there is a next page');

  const { sql, params } = state.queries[0];
  assert.match(sql, /agent_id = \$1/);
  assert.match(sql, /ORDER BY date_time DESC, log_id DESC/);
  assert.deepEqual(params, [AGENT_B, 3]);
  assert.equal(state.committed, 1);
  assert.deepEqual(state.audits, [{
    crudAction: 'Read', entityId: 'audit:list', attributeName: null, beforeValue: null,
    afterValue: JSON.stringify({ event: 'AUDIT_VIEWED', recordsReturned: 2 }), agentId: ADMIN_ID
  }]);
});

test('invalid filters are rejected before any query', async t => {
  const state = auditDb([]);
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  for (const query of ['?action=Approve', '?pageSize=500', '?from=yesterday', '?cursor=%21', '?status=Active']) {
    const result = await call(`${PATH}${query}`, 'admin');
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED', query);
  }
  assert.equal(state.queries.length, 0);
});

test('the admin client list is still served at /api/admin/clients', async t => {
  const state = fakeDb(sql => sql.includes('COUNT(*)') ? { rows: [{ total: '0' }] } : { rows: [] });
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await call('/api/admin/clients', 'admin');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.items, []);
});
