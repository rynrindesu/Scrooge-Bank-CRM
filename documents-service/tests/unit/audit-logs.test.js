'use strict';
// IDT-125: GET /api/onboarding/audit-logs is shared.listAuditLogs() on this
// service's pool. @crm/shared tests the SQL; these tests cover the mounting:
// who may call it, and that it reads documents' pool and audits the view.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const tokens = {
  agent: { sub: AGENT_ID, username: 'agent1', 'cognito:groups': ['Agent'], client_id: 'web' },
  admin: { sub: ADMIN_ID, username: 'admin1', 'cognito:groups': ['Admin'], client_id: 'web' },
};
const verifier = {
  verify: async (token) => {
    if (!tokens[token]) throw new Error('bad signature');
    return tokens[token];
  },
};

const ROW = {
  log_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', crud_action: 'Update', entity_id: 'job-1',
  attribute_name: 'status', before_value: 'Open', after_value: 'ExtractionPending',
  agent_id: AGENT_ID, date_time: new Date('2026-10-20T08:00:00Z'),
};

/** A fake pool answering the shared handler's list, count and Read-entry queries. */
function fakePool() {
  const queries = [];
  return {
    queries,
    async query(text, values) {
      queries.push({ text, values });
      if (text.startsWith('SELECT COUNT(*)')) return { rows: [{ total_items: '1' }] };
      if (text.startsWith('SELECT log_id,')) return { rows: [ROW] };
      if (text.startsWith('INSERT INTO')) return { rows: [{ log_id: 'read-entry' }] };
      throw new Error(`unexpected query: ${text}`);
    },
  };
}

async function serve(t, pool) {
  const app = createApp({ verifier, checkActive: async () => true, jobs: {}, getPool: async () => pool });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (query = '', token = 'admin') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/onboarding/audit-logs${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return { status: res.status, body: await res.json() };
  };
}

test('only Admins can read the audit trail', async (t) => {
  const pool = fakePool();
  const call = await serve(t, pool);
  assert.equal((await call('', null)).status, 401);
  const agent = await call('', 'agent');
  assert.equal(agent.status, 403);
  assert.equal(agent.body.error.code, 'FORBIDDEN');
  assert.equal(pool.queries.length, 0);
});

test('Admins get documents.audit_log in the shared response shape, and the view is audited', async (t) => {
  const pool = fakePool();
  const call = await serve(t, pool);
  const { status, body } = await call(`?crudAction=Update&entityId=job-1`);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    items: [{
      logId: ROW.log_id, crudAction: 'Update', entityId: 'job-1', attributeName: 'status',
      beforeValue: 'Open', afterValue: 'ExtractionPending', agentId: AGENT_ID, dateTime: '2026-10-20T08:00:00.000Z',
    }],
    page: 1, pageSize: 20, totalItems: 1,
  });
  assert.ok(pool.queries[0].values.includes('Update') && pool.queries[0].values.includes('job-1'));
  const insert = pool.queries.find((q) => q.text.startsWith('INSERT INTO'));
  assert.ok(insert.values.includes(ADMIN_ID), 'the Read entry is recorded against the Admin');
});

test('invalid filters are rejected before any query', async (t) => {
  const pool = fakePool();
  const call = await serve(t, pool);
  for (const query of ['?crudAction=Approve', '?pageSize=500', '?from=yesterday', '?status=Active']) {
    const result = await call(query);
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED', query);
  }
  assert.equal(pool.queries.length, 0);
});
