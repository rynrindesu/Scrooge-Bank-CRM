'use strict';
/**
 * IDT-125: GET /api/admin/transactions/audit-logs, the transactions.audit_log trail for the Admin Audit page.
 * Served by shared.listAuditLogs() on this service's pool; @crm/shared tests its SQL, so only the wiring is checked:
 * who may call it, that the rows come back shaped, that the view is audited, and that bad filters never reach a query.
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
process.env.DB_SCHEMA = 'transactions';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const PATH = '/api/admin/transactions/audit-logs';
const payloads = {
  agent: { sub: ADMIN_ID, iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: ADMIN_ID, iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  service: { client_id: 'internal', scope: 'crm/internal' },
};
const verifier = { verify: async (token) => { if (!payloads[token]) throw new Error('bad signature'); return payloads[token]; } };

const ROW = {
  log_id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001', crud_action: 'Read',
  entity_id: 'cccccccc-cccc-4ccc-8ccc-000000000001', attribute_name: null,
  before_value: null, after_value: null, agent_id: ADMIN_ID, date_time: new Date('2026-10-20T09:00:00Z'),
};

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

async function withServer(state, fn) {
  const app = createApp({ db: state.db, verifier, checkActive: async () => true });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, token) => fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  try { await fn(call); } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('the audit trail rejects missing tokens, Agents and service tokens', async () => {
  const state = auditPool();
  await withServer(state, async (call) => {
    assert.equal((await call(PATH)).status, 401);
    for (const token of ['agent', 'service']) assert.equal((await call(PATH, token)).status, 403, token);
  });
  assert.equal(state.queries.length, 0);
});

test('an Admin gets transactions.audit_log through the shared handler, and the view is audited', async () => {
  const state = auditPool();
  await withServer(state, async (call) => {
    const res = await call(`${PATH}?pageSize=20&agentId=${ADMIN_ID}`, 'admin');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      items: [{
        logId: ROW.log_id, crudAction: 'Read', entityId: ROW.entity_id, attributeName: null,
        beforeValue: null, afterValue: null, agentId: ADMIN_ID, dateTime: '2026-10-20T09:00:00.000Z',
      }],
      page: 1, pageSize: 20, totalItems: 1,
    });
  });
  assert.ok(state.queries[0].values.includes(ADMIN_ID), 'the agentId filter reaches the query');
  const insert = state.queries.find((q) => q.text.startsWith('INSERT INTO'));
  assert.ok(insert.values.includes(ADMIN_ID), 'the Read entry is recorded against the Admin');
});

test('invalid filters are rejected before any query', async () => {
  const state = auditPool();
  await withServer(state, async (call) => {
    for (const query of ['?crudAction=Approve', '?pageSize=500', '?from=yesterday', '?status=Active']) {
      const res = await call(`${PATH}${query}`, 'admin');
      assert.equal(res.status, 400, query);
      assert.equal((await res.json()).error.code, 'VALIDATION_FAILED', query);
    }
  });
  assert.equal(state.queries.length, 0);
});

test('the Admin transaction list is still served at /api/admin/transactions', async () => {
  const state = auditPool();
  state.db.withTransaction = async (fn) => fn({ query: async (sql) => ({ rows: /count\(\*\)/i.test(sql) ? [{ count: 0 }] : [] }) });
  state.db.writeAudit = async () => {};
  state.db.getPool = async () => ({ query: async (sql) => ({ rows: /count\(\*\)/i.test(sql) ? [{ count: 0 }] : [] }) });
  await withServer(state, async (call) => {
    assert.equal((await call('/api/admin/transactions', 'admin')).status, 200);
  });
});
