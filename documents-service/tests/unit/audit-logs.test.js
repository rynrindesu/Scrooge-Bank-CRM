'use strict';
// IDT-125: GET /api/onboarding/audit-logs. The database is faked here, so these
// tests cover access, validation, the SQL filters and cursor paging.
// tests/integration/audit-logs.test.js runs the SQL for real.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');
const { createAuditLogs } = require('../../src/audit-logs');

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

function logRow(n) {
  return {
    log_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`,
    crud_action: 'Update', entity_id: 'job-1', agent_id: AGENT_ID, attribute_name: 'status',
    before_value: 'Open', after_value: 'ExtractionPending',
    timestamp: `2026-10-20T08:00:${String(59 - n).padStart(2, '0')}.000123Z`,
  };
}

/** Answers the list query with `rows` and records the query and audit entries. */
function fakeDb(rows = []) {
  const calls = [];
  const audit = [];
  const tx = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM audit_log/.test(sql)) return { rows };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return {
    calls,
    audit,
    withTransaction: async (fn) => fn(tx),
    async writeAudit(auditTx, entry) {
      assert.equal(auditTx, tx, 'the Read entry must use the list transaction');
      audit.push(entry);
    },
  };
}

async function serve(t, db) {
  const app = createApp({ verifier, checkActive: async () => true, jobs: {}, auditLogs: createAuditLogs(db) });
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
  const db = fakeDb();
  const call = await serve(t, db);
  assert.equal((await call('', null)).status, 401);
  const agent = await call('', 'agent');
  assert.equal(agent.status, 403);
  assert.equal(agent.body.error.code, 'FORBIDDEN');
  assert.equal(db.calls.length, 0);
});

test('newest first, the user-service item shape, and the view is audited', async (t) => {
  const db = fakeDb([logRow(0), logRow(1)]);
  const call = await serve(t, db);
  const { status, body } = await call();

  assert.equal(status, 200);
  assert.deepEqual(body, {
    items: [0, 1].map((n) => ({
      logId: logRow(n).log_id, action: 'Update', timestamp: logRow(n).timestamp,
      actorId: AGENT_ID, actorName: null, targetId: 'job-1', targetName: null,
      attributeName: 'status', beforeValue: 'Open', afterValue: 'ExtractionPending',
    })),
    pageSize: 25,
    nextCursor: null,
  });
  assert.match(db.calls[0].sql, /ORDER BY date_time DESC, log_id DESC/);
  assert.deepEqual(db.calls[0].params, [26], 'one extra row to detect a next page');
  assert.deepEqual(db.audit, [{
    crudAction: 'Read', entityId: 'audit:list', agentId: ADMIN_ID,
    afterValue: { event: 'AUDIT_VIEWED', recordsReturned: 2 },
  }]);
});

test('filters become bound parameters', async (t) => {
  const db = fakeDb();
  const call = await serve(t, db);
  const from = '2026-10-01T00:00:00.000Z';
  const to = '2026-10-02T00:00:00.000Z';
  const q = `?action=Read&actorId=${AGENT_ID}&targetId=job-1&from=${from}&to=${to}&pageSize=10`;
  assert.equal((await call(q)).status, 200);

  const { sql, params } = db.calls[0];
  for (const clause of ['crud_action = $1', 'agent_id = $2', 'entity_id = $3', 'date_time >= $4', 'date_time < $5', 'LIMIT $6'])
    assert.ok(sql.includes(clause), clause);
  assert.deepEqual(params, ['Read', AGENT_ID, 'job-1', from, to, 11]);
});

test('a full page returns a cursor that continues after its last row', async (t) => {
  const db = fakeDb([logRow(0), logRow(1), logRow(2)]);
  const call = await serve(t, db);
  const first = await call('?pageSize=2');
  assert.equal(first.body.items.length, 2);
  assert.ok(first.body.nextCursor);

  await call(`?pageSize=2&cursor=${first.body.nextCursor}`);
  const { sql, params } = db.calls[1];
  assert.match(sql, /\(date_time, log_id\) < \(\$1::timestamptz, \$2::uuid\)/);
  assert.deepEqual(params, [logRow(1).timestamp, logRow(1).log_id, 3]);
});

test('invalid filters are rejected before any query', async (t) => {
  const db = fakeDb();
  const call = await serve(t, db);
  const cases = {
    '?action=Approve': 'action',
    '?pageSize=0': 'pageSize',
    '?pageSize=101': 'pageSize',
    '?from=2026-10-01': 'from',
    '?from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z': 'to',
    '?cursor=not!base64': 'cursor',
    [`?cursor=${Buffer.from('{"at":"x"}').toString('base64url')}`]: 'cursor',
    '?actorId=': 'actorId',
    '?page=2': 'page',
    '?action=Read&action=Update': 'action',
  };
  for (const [query, field] of Object.entries(cases)) {
    const { status, body } = await call(query);
    assert.equal(status, 400, query);
    assert.equal(body.error.code, 'VALIDATION_FAILED', query);
    assert.equal(body.error.details[0].field, field, query);
  }
  assert.equal(db.calls.length, 0);
});
