'use strict';
/**
 * The churn-score API through real HTTP, with a fake database, client-service lookup and queue:
 *   - health is public; everything else needs a user token, and no route accepts a service token
 *   - GET churn-score: an Agent sees only a client assigned to them now (404 otherwise); an Admin
 *     sees any; a client never scored is 404; the read is audited
 *   - the at-risk lists: an Agent only their own, an Admin any Agent's or all; riskLevel ignores case
 *   - recalculation: Admin only, 202 { status: "queued" }, the Lambda's message format, and a single
 *     client must exist and be Active
 */
process.env.SERVICE_NAME = 'scoring-service';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'svc-client';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('@crm/shared');
const { createApp } = require('../src/app');

const AGENT = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENT = '33333333-3333-4333-8333-333333333333';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CLIENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GONE_CLIENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DEACTIVATED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REQUEST_ID = '99999999-9999-4999-8999-999999999999';

const tokens = {
  agent: { sub: AGENT, username: 'agent', 'cognito:groups': ['Agent'], client_id: 'web' },
  admin: { sub: ADMIN, username: 'admin', 'cognito:groups': ['Admin'], client_id: 'web' },
  root: { sub: ADMIN, username: 'root', 'cognito:groups': ['RootAdmin'], client_id: 'web' },
  service: { client_id: 'svc-client', scope: 'crm/internal' },
};
const verifier = { verify: async (token) => { if (!tokens[token]) throw new Error('bad'); return tokens[token]; } };

const scoreRow = {
  client_id: CLIENT, assigned_agent_id: AGENT, risk_score: '0.8123', risk_level: 'High', based_on_account_count: 2,
  reasons: ['No recent transactions'], suggested_actions: ['Call the client'], reasoning: 'Activity stopped.',
  model_version: 'churn-lr-v1', calculated_at: new Date('2026-10-24T18:05:00Z'),
};

function fakeDb({ rows = [scoreRow], total = rows.length } = {}) {
  const state = { queries: [], audits: [] };
  state.db = {
    withTransaction: async (fn) => fn({
      query: async (sql, params) => {
        state.queries.push({ sql, params });
        if (/count\(\*\)/.test(sql)) return { rows: [{ total }] };
        if (/^SET TRANSACTION/.test(sql)) return { rows: [] };
        return { rows };
      },
    }),
    writeAudit: async (tx, entry) => {
      assert.equal(typeof tx.query, 'function', 'audited in the same transaction');
      state.audits.push(entry);
    },
  };
  return state;
}

const clients = {
  [CLIENT]: { assignedAgentId: AGENT, status: 'Active' },
  [OTHER_CLIENT]: { assignedAgentId: OTHER_AGENT, status: 'Active' },
  [DEACTIVATED]: { assignedAgentId: AGENT, status: 'Deactivated' },
};

async function start(t, { db = fakeDb(), findClient, queueRun } = {}) {
  const queued = [];
  const lookups = [];
  const app = createApp({
    verifier,
    checkActive: async () => true,
    db: db.db,
    findClient: findClient || (async (id) => { lookups.push(id); return clients[id] || null; }),
    queueRun: queueRun || (async (message) => { queued.push(message); }),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (path, token, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { call, queued, lookups, db };
}

test('GET /health is public; other routes need a user token and refuse service tokens', async (t) => {
  const { call } = await start(t);
  assert.deepEqual((await call('/health')).body, { status: 'ok' });
  assert.equal((await call(`/api/clients/${CLIENT}/churn-score`)).status, 401);
  for (const [method, path] of [
    ['GET', `/api/clients/${CLIENT}/churn-score`],
    ['POST', `/api/clients/${CLIENT}/churn-score/recalculate`],
    ['POST', '/api/scoring/recalculate'],
    ['GET', `/api/agents/${AGENT}/churn-scores`],
    ['GET', '/api/admin/churn-scores'],
  ]) {
    const res = await call(path, 'service', { method });
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
});

test('an Agent sees their own client\'s score in the agreed shape, audited', async (t) => {
  const { call, db } = await start(t);
  const res = await call(`/api/clients/${CLIENT}/churn-score`, 'agent');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(res.body, {
    clientId: CLIENT, assignedAgentId: AGENT, riskScore: 0.8123, riskLevel: 'High', basedOnAccountCount: 2,
    reasons: ['No recent transactions'], suggestedActions: ['Call the client'], reasoning: 'Activity stopped.',
    modelVersion: 'churn-lr-v1', calculatedAt: '2026-10-24T18:05:00.000Z', reasoningGeneratedAt: null, taskId: null,
  });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: CLIENT, agentId: AGENT }]);
});

test('another Agent\'s client, or one client-service does not know, is 404 before any read', async (t) => {
  const { call, db } = await start(t);
  for (const id of [OTHER_CLIENT, GONE_CLIENT]) {
    const res = await call(`/api/clients/${id}/churn-score`, 'agent');
    assert.equal(res.status, 404, id);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  }
  assert.equal(db.queries.length, 0);
  assert.equal(db.audits.length, 0);
});

test('an Admin sees any client without a client-service call; a client never scored is 404', async (t) => {
  const { call, lookups } = await start(t);
  assert.equal((await call(`/api/clients/${OTHER_CLIENT}/churn-score`, 'admin')).status, 200);
  assert.equal((await call(`/api/clients/${OTHER_CLIENT}/churn-score`, 'root')).status, 200);
  assert.deepEqual(lookups, []);
  const { call: callEmpty } = await start(t, { db: fakeDb({ rows: [] }) });
  const res = await callEmpty(`/api/clients/${CLIENT}/churn-score`, 'admin');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.message, 'This client has not been scored yet');
});

test('client-service being down is 503 for an Agent, not a 404', async (t) => {
  const { call } = await start(t, {
    findClient: async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'The client could not be checked. Try again later.'); },
  });
  const res = await call(`/api/clients/${CLIENT}/churn-score`, 'agent');
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'DEPENDENCY_UNAVAILABLE');
});

test('a malformed client id is 400', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('/api/clients/not-a-uuid/churn-score', 'admin')).status, 400);
});

test('the at-risk list: riskLevel=high ignores case, pages, and is audited with its filters', async (t) => {
  const { call, db } = await start(t, { db: fakeDb({ total: 41 }) });
  const res = await call(`/api/agents/${AGENT}/churn-scores?riskLevel=high&page=3&pageSize=10`, 'agent');
  assert.equal(res.status, 200);
  assert.equal(res.body.totalItems, 41);
  assert.equal(res.body.page, 3);
  assert.equal(res.body.pageSize, 10);
  assert.equal(res.body.items[0].clientId, CLIENT);
  const list = db.queries.find((q) => /LIMIT/.test(q.sql));
  assert.deepEqual(list.params, [AGENT, 'High', 10, 20]);
  assert.match(list.sql, /ORDER BY risk_score DESC NULLS LAST/);
  assert.deepEqual(db.audits, [{
    crudAction: 'Read', entityId: 'churn-scores:list', agentId: AGENT,
    afterValue: { agentId: AGENT, riskLevel: 'High', page: 3, pageSize: 10 },
  }]);
});

test('an Agent cannot open another Agent\'s list; an Admin can, and sees everyone at /api/admin', async (t) => {
  const { call, db } = await start(t);
  assert.equal((await call(`/api/agents/${OTHER_AGENT}/churn-scores`, 'agent')).status, 404);
  assert.equal((await call(`/api/agents/${OTHER_AGENT}/churn-scores`, 'admin')).status, 200);
  assert.equal((await call('/api/admin/churn-scores', 'agent')).status, 403);
  const all = await call('/api/admin/churn-scores?riskLevel=Unscored', 'admin');
  assert.equal(all.status, 200);
  const list = db.queries.filter((q) => /LIMIT/.test(q.sql)).pop();
  assert.deepEqual(list.params, ['Unscored', 20, 0], 'no Agent filter for the Admin rollup');
});

test('bad list queries are 400 before any read', async (t) => {
  const { call, db } = await start(t);
  for (const query of ['riskLevel=critical', 'pageSize=101', 'page=0', 'page=abc', 'status=Active']) {
    const res = await call(`/api/admin/churn-scores?${query}`, 'admin');
    assert.equal(res.status, 400, query);
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  }
  assert.equal(db.queries.length, 0);
});

test('Admin batch recalculation queues one run message and returns 202 queued', async (t) => {
  const { call, queued } = await start(t);
  const res = await call('/api/scoring/recalculate', 'admin', { method: 'POST', headers: { 'X-Request-Id': REQUEST_ID } });
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { status: 'queued' });
  assert.deepEqual(queued, [{ requestedBy: ADMIN, requestId: REQUEST_ID }]);
  assert.equal((await call('/api/scoring/recalculate', 'admin', { method: 'POST', body: {} })).status, 202);
  assert.equal((await call('/api/scoring/recalculate', 'admin', { method: 'POST', body: { all: true } })).status, 400);
  assert.equal((await call('/api/scoring/recalculate', 'agent', { method: 'POST' })).status, 403);
  assert.equal(queued.length, 2);
});

test('single-client recalculation: Active client queued; unknown 404; Deactivated 409; Agent 403', async (t) => {
  const { call, queued } = await start(t);
  const ok = await call(`/api/clients/${CLIENT.toUpperCase()}/churn-score/recalculate`, 'admin', { method: 'POST' });
  assert.equal(ok.status, 202);
  assert.deepEqual(ok.body, { status: 'queued' });
  assert.equal(queued[0].clientId, CLIENT, 'the id is lowercased');
  assert.equal(queued[0].requestedBy, ADMIN);

  const gone = await call(`/api/clients/${GONE_CLIENT}/churn-score/recalculate`, 'admin', { method: 'POST' });
  assert.equal(gone.status, 404);
  const deactivated = await call(`/api/clients/${DEACTIVATED}/churn-score/recalculate`, 'admin', { method: 'POST' });
  assert.equal(deactivated.status, 409);
  assert.equal(deactivated.body.error.code, 'INVALID_STATE');
  assert.equal((await call(`/api/clients/${CLIENT}/churn-score/recalculate`, 'agent', { method: 'POST' })).status, 403);
  assert.equal(queued.length, 1);
});

test('GET /api/scoring/audit-logs: Admins read scoring.audit_log (the view is audited); Agents and services 403', async (t) => {
  const row = {
    log_id: 'eeeeeeee-eeee-4eee-8eee-000000000001', crud_action: 'Update', entity_id: CLIENT, attribute_name: 'followUpTask',
    before_value: null, after_value: '{"created":true}', agent_id: 'system:scoring', date_time: new Date('2026-11-02T05:45:00Z'),
  };
  const queries = [];
  const db = fakeDb();
  db.db.getPool = async () => ({
    query: async (text, values) => {
      queries.push({ text, values });
      if (text.startsWith('SELECT COUNT(*)')) return { rows: [{ total_items: '1' }] };
      if (text.startsWith('SELECT log_id,')) return { rows: [row] };
      if (text.startsWith('INSERT INTO')) return { rows: [{ log_id: 'read-entry' }] };
      throw new Error(`Unexpected query: ${text}`);
    },
  });
  const { call } = await start(t, { db });

  for (const token of ['agent', 'service']) assert.equal((await call('/api/scoring/audit-logs', token)).status, 403, token);
  assert.equal(queries.length, 0);

  const res = await call('/api/scoring/audit-logs?pageSize=20', 'admin');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    items: [{
      logId: row.log_id, crudAction: 'Update', entityId: CLIENT, attributeName: 'followUpTask', beforeValue: null,
      afterValue: '{"created":true}', agentId: 'system:scoring', dateTime: '2026-11-02T05:45:00.000Z',
    }],
    page: 1, pageSize: 20, totalItems: 1,
  });
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO'));
  assert.ok(insert.values.includes(ADMIN), 'the Read entry is recorded against the Admin');
});
