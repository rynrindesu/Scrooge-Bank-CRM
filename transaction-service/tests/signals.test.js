'use strict';
/**
 * Tests POST /api/transactions/signals (src/routes/signals.js), the churn-scoring Lambda's pooled
 * transaction signals, against a fake database and through the real app for the access rules:
 *   - scoring service tokens only: no token is 401, Agents and Admins are 403
 *   - the body is checked (windowDays, 1 to 100 clients, UUIDs) before any query runs
 *   - the windows are measured back from now: recent = the last windowDays, previous = the ones before
 *   - each account is sent paired with its own client, and duplicates are merged
 *   - every client asked about comes back, with zeros for a client the query found nothing for
 *   - no audit entry: only aggregates leave, for a service
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSignalRoutes, parseBody } = require('../src/routes/signals');
const { createApp } = require('../src/app');

const NOW = new Date('2026-10-24T00:00:00.000Z');
const C1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const C2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const A1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const A2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const A3 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function fakeDb(rows = []) {
  const calls = [];
  const audits = [];
  return {
    calls,
    audits,
    query: async (sql, params) => { calls.push({ sql, params }); return { rows }; },
    writeAudit: async (_tx, entry) => { audits.push(entry); },
  };
}

async function run(db, body) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createSignalRoutes({ db, now: () => NOW }).signals({ body, caller: { type: 'service', clientId: 'internal' } }, res);
  return res.body;
}

test('signals come back for every client asked about, in the agreed shape', async () => {
  const db = fakeDb([{
    client_id: C1, last_transaction_date: new Date('2026-10-20T03:00:00Z'), recent_count: 12, previous_count: 20,
    recent_net_flow: '-1500.50', previous_net_flow: '300.00', recent_failed_count: 2,
  }]);
  const body = await run(db, { windowDays: 30, clients: [{ clientId: C1, accountIds: [A1, A2] }, { clientId: C2, accountIds: [A3] }] });
  assert.deepEqual(body, {
    items: [
      { clientId: C1, lastTransactionDate: '2026-10-20T03:00:00.000Z', recentCount: 12, previousCount: 20,
        recentNetFlow: '-1500.50', previousNetFlow: '300.00', recentFailedCount: 2 },
      { clientId: C2, lastTransactionDate: null, recentCount: 0, previousCount: 0,
        recentNetFlow: '0.00', previousNetFlow: '0.00', recentFailedCount: 0 },
    ],
  });
});

test('accounts are sent paired with their own client, and the windows are measured back from now', async () => {
  const db = fakeDb();
  await run(db, { windowDays: 30, clients: [{ clientId: C1, accountIds: [A1, A2] }, { clientId: C2, accountIds: [A3] }] });
  assert.equal(db.calls.length, 1, 'one aggregate query');
  const [clientIds, accountIds, recentFrom, to, previousFrom] = db.calls[0].params;
  assert.deepEqual(clientIds, [C1, C1, C2]);
  assert.deepEqual(accountIds, [A1, A2, A3]);
  assert.equal(to.toISOString(), NOW.toISOString());
  assert.equal(recentFrom.toISOString(), '2026-09-24T00:00:00.000Z');
  assert.equal(previousFrom.toISOString(), '2026-08-25T00:00:00.000Z');
  assert.match(db.calls[0].sql, /t\.account_id = r\.account_id AND t\.client_id = r\.client_id/);
  assert.match(db.calls[0].sql, /t\.status = 'Completed'/, 'net flow counts Completed transactions only');
  assert.doesNotMatch(db.calls[0].sql, /SELECT \*\s+FROM transaction/, 'raw transactions are never read out');
});

test('the read writes no audit entry', async () => {
  const db = fakeDb();
  await run(db, { windowDays: 30, clients: [{ clientId: C1, accountIds: [A1] }] });
  assert.deepEqual(db.audits, []);
});

test('ids are lowercased and a client sent twice is merged', () => {
  const { clients } = parseBody({ windowDays: 7, clients: [
    { clientId: C1.toUpperCase(), accountIds: [A1.toUpperCase()] },
    { clientId: C1, accountIds: [A1, A2] },
  ] });
  assert.deepEqual(clients, [{ clientId: C1, accountIds: [A1, A2] }]);
});

test('a bad body is refused before any query runs', async () => {
  const many = Array.from({ length: 101 }, () => ({ clientId: C1, accountIds: [A1] }));
  const bodies = [
    null,
    [],
    { clients: [{ clientId: C1, accountIds: [A1] }] },
    { windowDays: 0, clients: [{ clientId: C1, accountIds: [A1] }] },
    { windowDays: 30.5, clients: [{ clientId: C1, accountIds: [A1] }] },
    { windowDays: 30, clients: [] },
    { windowDays: 30, clients: many },
    { windowDays: 30, clients: [{ clientId: 'nope', accountIds: [A1] }] },
    { windowDays: 30, clients: [{ clientId: C1, accountIds: [] }] },
    { windowDays: 30, clients: [{ clientId: C1, accountIds: ['nope'] }] },
    { windowDays: 30, clients: [{ clientId: C1, accountIds: [A1] }], extra: true },
  ];
  for (const body of bodies) {
    const db = fakeDb();
    await assert.rejects(run(db, body), (err) => err.code === 'VALIDATION_FAILED', JSON.stringify(body));
    assert.equal(db.calls.length, 0);
    assert.equal(db.audits.length, 0);
  }
});

test('only service tokens get in: no token 401, Agents and Admins 403', async (t) => {
  const payloads = {
    agent: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
    admin: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
    service: { client_id: 'internal', scope: 'crm/internal' },
  };
  const verifier = { verify: async (token) => { if (!payloads[token]) throw new Error('bad'); return payloads[token]; } };
  const db = fakeDb();
  const app = createApp({ db, verifier, checkActive: async () => true });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = (token) => fetch(`http://127.0.0.1:${server.address().port}/api/transactions/signals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ windowDays: 30, clients: [{ clientId: C1, accountIds: [A1] }] }),
  });
  assert.equal((await post()).status, 401);
  assert.equal((await post('agent')).status, 403);
  assert.equal((await post('admin')).status, 403);
  const ok = await post('service');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).items[0].clientId, C1);
});

test('a full page of clients fits the body limit, and other routes keep the smaller limit', async (t) => {
  const payloads = { service: { client_id: 'internal', scope: 'crm/internal' } };
  const verifier = { verify: async (token) => { if (!payloads[token]) throw new Error('bad'); return payloads[token]; } };
  const db = fakeDb();
  const app = createApp({ db, verifier, checkActive: async () => true });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer service' },
    body: JSON.stringify(body),
  });
  const id = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const page = (clients, accounts) => ({
    windowDays: 30,
    clients: Array.from({ length: clients }, (_, c) => ({
      clientId: id('aaaaaaaa', c),
      accountIds: Array.from({ length: accounts }, (_unused, a) => id('bbbbbbbb', c * 1000 + a)),
    })),
  });

  // 100 clients with 3 accounts is the required workload and about 18 KB: it used to fail with a 400.
  const workload = page(100, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(workload)) > 16 * 1024);
  assert.equal((await post('/api/transactions/signals', workload)).status, 200);
  // The most the route accepts must also fit.
  assert.equal((await post('/api/transactions/signals', page(100, 100))).status, 200);
  // Anything larger is refused before it reaches the route.
  assert.equal((await post('/api/transactions/signals', { windowDays: 30, padding: 'x'.repeat(600 * 1024) })).status, 400);
  // Other routes keep their limit.
  const big = await post('/api/transactions/account-summaries', { padding: 'x'.repeat(20 * 1024) });
  assert.equal(big.status, 400);
  assert.match((await big.json()).error.message, /too large/i);
});
