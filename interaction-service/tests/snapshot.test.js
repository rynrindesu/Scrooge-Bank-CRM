'use strict';

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shared = require('@crm/shared');
const { AppError } = shared;
const { createApp } = require('../src/app');

// --- IDs ---
const AGENT_ID       = 'a0000000-0000-4000-8000-000000000001';
const OTHER_AGENT_ID = 'a0000000-0000-4000-8000-000000000002';
const ALICE_ID       = 'c0000000-0000-4000-8000-000000000001';
const EMPTY_ID       = 'c0000000-0000-4000-8000-000000000099'; // not in seed

// --- Fixtures (from snapshot-mock.md) ---
const aliceProfile = {
  clientId: ALICE_ID, fullName: 'Alice Ang', dateOfBirth: '1990-05-15',
  nationality: 'Singaporean', nricPassport: 'S0000001A',
  email: 'alice.ang@example.com', phone: '+65 9111 2222',
  address: '123 Orchard Road #05-01, Singapore 238858',
  assignedAgentId: AGENT_ID, status: 'Active',
  createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-01-10T08:00:00.000Z',
};

const emptyClientProfile = {
  clientId: EMPTY_ID, fullName: 'Empty Client', assignedAgentId: AGENT_ID, status: 'Active',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

const aliceAccounts = {
  items: [
    { accountId: 'ac000000-0000-4000-8000-000000000001', clientId: ALICE_ID, accountNumber: 'SGD-001-234567', accountType: 'Savings',  balance: '8750.00',  currency: 'SGD', status: 'Active', createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-09-20T00:00:00.000Z' },
    { accountId: 'ac000000-0000-4000-8000-000000000002', clientId: ALICE_ID, accountNumber: 'SGD-001-234568', accountType: 'Current', balance: '12500.00', currency: 'SGD', status: 'Active', createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-09-22T00:00:00.000Z' },
  ],
  page: 1, pageSize: 20, totalItems: 2,
};

const emptyAccounts    = { items: [], page: 1, pageSize: 20, totalItems: 0 };
const emptyTransactions = { items: [], page: 1, pageSize: 20, totalItems: 0 };

// 15 transactions — handler must trim to 5 sorted by date desc
const aliceTransactions = {
  items: [
    { transactionId: 't0000000-0000-4000-8000-000000000001', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '5000.00',  date: '2026-09-10T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000002', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '1200.00',  date: '2026-09-11T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000003', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '800.00',   date: '2026-09-12T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000004', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '500.00',   date: '2026-09-13T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000005', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '3000.00',  date: '2026-09-14T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000006', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '2000.00',  date: '2026-09-15T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000007', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '1500.00',  date: '2026-09-16T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000008', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '750.00',   date: '2026-09-17T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000009', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '2200.00',  date: '2026-09-18T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000010', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '300.00',   date: '2026-09-20T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000011', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000002', transactionType: 'Deposit',    amount: '10000.00', date: '2026-09-15T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000012', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000002', transactionType: 'Withdrawal', amount: '3000.00',  date: '2026-09-17T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000013', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000002', transactionType: 'Deposit',    amount: '5000.00',  date: '2026-09-19T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000014', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000002', transactionType: 'Withdrawal', amount: '1500.00',  date: '2026-09-21T00:00:00.000Z', status: 'Completed' },
    { transactionId: 't0000000-0000-4000-8000-000000000015', clientId: ALICE_ID, accountId: 'ac000000-0000-4000-8000-000000000002', transactionType: 'Deposit',    amount: '2000.00',  date: '2026-09-22T00:00:00.000Z', status: 'Completed' },
  ],
  page: 1, pageSize: 20, totalItems: 15,
};

const profileMap     = { [ALICE_ID]: aliceProfile, [EMPTY_ID]: emptyClientProfile };
const accountMap     = { [ALICE_ID]: aliceAccounts, [EMPTY_ID]: emptyAccounts };
const transactionMap = { [ALICE_ID]: aliceTransactions, [EMPTY_ID]: emptyTransactions };

// --- Mock factory ---
let serviceCalls = [];

function buildMock({ failProfile = null, failAccounts = false, failTransactions = false } = {}) {
  return async (url, options) => {
    serviceCalls.push({ url, options });
    const parsedUrl = new URL(url);
    const isAccounts = /\/accounts$/.test(parsedUrl.pathname);
    const isTransactions = /\/transactions$/.test(parsedUrl.pathname);

    if (!isAccounts && !isTransactions) {
      if (failProfile === 'not-found')  throw new AppError('NOT_FOUND', 'Client not found');
      if (failProfile === 'unreachable') throw new AppError('DEPENDENCY_UNAVAILABLE');
      const id = parsedUrl.pathname.split('/api/clients/')[1];
      return { data: profileMap[id] || aliceProfile };
    }
    if (isAccounts) {
      if (failAccounts) throw new AppError('DEPENDENCY_UNAVAILABLE');
      const id = parsedUrl.pathname.split('/api/clients/')[1].replace('/accounts', '');
      return { data: accountMap[id] || aliceAccounts };
    }
    if (failTransactions) throw new AppError('DEPENDENCY_UNAVAILABLE');
    const id = parsedUrl.pathname.split('/api/clients/')[1].replace('/transactions', '');
    const data = transactionMap[id] || aliceTransactions;
    const page = Number(parsedUrl.searchParams.get('page') || 1);
    const pageSize = Number(parsedUrl.searchParams.get('pageSize') || 20);
    const start = (page - 1) * pageSize;
    const items = [...data.items]
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(start, start + pageSize);
    return { data: { ...data, items, page, pageSize } };
  };
}

// Mutable reference — swapped per test
let callServiceImpl = buildMock();
const database = { callService: (url, opts) => callServiceImpl(url, opts) };

// Test verifier — maps token string → Cognito payload
const verifier = {
  verify: async (token) => {
    const map = {
      'agent':       { sub: AGENT_ID,       iat: 9999999999, 'cognito:groups': ['Agent'] },
      'other-agent': { sub: OTHER_AGENT_ID, iat: 9999999999, 'cognito:groups': ['Agent'] },
      'admin':       { sub: 'a0000000-0000-4000-8000-000000000099', iat: 9999999999, 'cognito:groups': ['Admin'] },
    };
    if (!map[token]) throw new Error('bad token');
    return map[token];
  },
};

const app = createApp({ database, authOptions: { verifier, checkActive: async () => true } });

let server, base, pool;
const LOG_FILE = path.join(__dirname, 'snapshot', 'test-log.txt');

describe('GET /api/clients/:clientId/snapshot', () => {

before(async () => {
  fs.writeFileSync(LOG_FILE, '');
  pool = await shared.getPool();
  await pool.query('TRUNCATE client_insight, task, interaction, client_goal, idempotency_key RESTART IDENTITY CASCADE');
  const seed = fs.readFileSync(path.join(__dirname, 'fixtures/seed.sql'), 'utf8');
  for (const stmt of seed.split(';').map(s => s.trim()).filter(Boolean)) {
    await pool.query(stmt);
  }
  server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', err => (err ? reject(err) : resolve(s)));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await pool.query('TRUNCATE client_insight, task, interaction, client_goal, idempotency_key RESTART IDENTITY CASCADE');
  await shared.closePool();
});

function get(clientId, token = 'agent') {
  return fetch(`${base}/api/clients/${clientId}/snapshot`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function recordTest(n, description, clientId, token, res) {
  const body = await res.clone().json().catch(() => null);
  const entry = [
    `Test ${n}: ${description}`,
    '',
    'Request:',
    `  GET /api/clients/${clientId}/snapshot`,
    `  Authorization: Bearer ${token}`,
    '',
    'Response:',
    `  Status: ${res.status}`,
    '  Body:',
    JSON.stringify(body, null, 2),
    '',
    '---',
    '',
  ].join('\n');
  fs.appendFileSync(LOG_FILE, entry);
}

test('1. happy path — all sections populated', async () => {
  callServiceImpl = buildMock();
  const res = await get(ALICE_ID);
  await recordTest(1, 'happy path — all sections populated', ALICE_ID, 'agent', res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.client.clientId, ALICE_ID);
  assert.equal(body.accounts.items.length, 2);
  assert.equal(body.recentTransactions.items.length, 5);
  assert.equal(body.recentInteractions.length, 4);
  assert.equal(body.goals.length, 2);
  assert.deepEqual(body.unavailable, []);
});

test('2. happy path, empty DB — interactions and goals are []', async () => {
  callServiceImpl = buildMock();
  const res = await get(EMPTY_ID);
  await recordTest(2, 'happy path, empty DB — interactions and goals are []', EMPTY_ID, 'agent', res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.recentInteractions, []);
  assert.deepEqual(body.goals, []);
  assert.deepEqual(body.unavailable, []);
});

test('3. client not found → 404', async () => {
  callServiceImpl = buildMock({ failProfile: 'not-found' });
  const res = await get(ALICE_ID);
  await recordTest(3, 'client not found → 404', ALICE_ID, 'agent', res);
  assert.equal(res.status, 404);
});

test('4. client service unreachable → 503', async () => {
  callServiceImpl = buildMock({ failProfile: 'unreachable' });
  const res = await get(ALICE_ID);
  await recordTest(4, 'client service unreachable → 503', ALICE_ID, 'agent', res);
  assert.equal(res.status, 503);
});

test('5. agent not assigned to client → 403', async () => {
  callServiceImpl = buildMock();
  const res = await get(ALICE_ID, 'other-agent');
  await recordTest(5, 'agent not assigned to client → 403', ALICE_ID, 'other-agent', res);
  assert.equal(res.status, 403);
});

test('6. accounts call fails — accounts null, listed in unavailable', async () => {
  callServiceImpl = buildMock({ failAccounts: true });
  const res = await get(ALICE_ID);
  await recordTest(6, 'accounts call fails — accounts null, listed in unavailable', ALICE_ID, 'agent', res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.accounts, null);
  assert.ok(body.unavailable.includes('accounts'));
  assert.ok(!body.unavailable.includes('recentTransactions'));
});

test('7. transactions call fails — recentTransactions null, listed in unavailable', async () => {
  callServiceImpl = buildMock({ failTransactions: true });
  const res = await get(ALICE_ID);
  await recordTest(7, 'transactions call fails — recentTransactions null, listed in unavailable', ALICE_ID, 'agent', res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.recentTransactions, null);
  assert.ok(body.unavailable.includes('recentTransactions'));
  assert.ok(!body.unavailable.includes('accounts'));
});

test('8. both parallel calls fail — DB sections still populated', async () => {
  callServiceImpl = buildMock({ failAccounts: true, failTransactions: true });
  const res = await get(ALICE_ID);
  await recordTest(8, 'both parallel calls fail — DB sections still populated', ALICE_ID, 'agent', res);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.accounts, null);
  assert.equal(body.recentTransactions, null);
  assert.ok(body.unavailable.includes('accounts'));
  assert.ok(body.unavailable.includes('recentTransactions'));
  assert.equal(body.recentInteractions.length, 4);
  assert.equal(body.goals.length, 2);
});

test('9. requests the first 10 transactions with required call options', async () => {
  serviceCalls = [];
  callServiceImpl = buildMock();
  const res = await get(ALICE_ID);
  await recordTest(9, 'requests the first 10 transactions with required call options', ALICE_ID, 'agent', res);
  assert.equal(res.status, 200);
  const { recentTransactions } = await res.json();
  assert.equal(recentTransactions.items.length, 5);
  assert.equal(recentTransactions.page, 1);
  assert.equal(recentTransactions.pageSize, 5);
  for (let i = 1; i < recentTransactions.items.length; i++) {
    assert.ok(
      new Date(recentTransactions.items[i - 1].date) >= new Date(recentTransactions.items[i].date),
    );
  }
  const transactionCall = serviceCalls.find(({ url }) => url.includes('/transactions'));
  assert.ok(transactionCall);
  assert.equal(
    transactionCall.url,
    `${process.env.TRANSACTION_SERVICE_URL}/api/clients/${ALICE_ID}/transactions?page=1&pageSize=5`,
  );
  assert.deepEqual(transactionCall.options, { timeoutMs: 3000, retries: 1 });
});

test('10. audit row written to audit_log on snapshot read', async () => {
  callServiceImpl = buildMock();
  const before = await pool.query(
    `SELECT count(*)::int AS n FROM interactions.audit_log WHERE entity_id = $1 AND crud_action = 'Read'`,
    [ALICE_ID],
  );
  const res = await get(ALICE_ID);
  await recordTest(10, 'audit row written to audit_log on snapshot read', ALICE_ID, 'agent', res);
  const after = await pool.query(
    `SELECT count(*)::int AS n FROM interactions.audit_log WHERE entity_id = $1 AND crud_action = 'Read'`,
    [ALICE_ID],
  );
  assert.equal(after.rows[0].n, before.rows[0].n + 1);
});

}); // describe GET /api/clients/:clientId/snapshot
