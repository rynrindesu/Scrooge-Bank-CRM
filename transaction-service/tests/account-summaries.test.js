'use strict';
/**
 * Tests POST /api/transactions/account-summaries (src/routes/account-summaries.js and
 * src/lib/account-summary.js), without a real database:
 *   - the body is checked before any query: 1 to 100 UUIDs, anything else is 400 VALIDATION_FAILED
 *   - only a service token gets in: no token is 401, a user token (Agent or Admin) is 403
 *   - the answer has the agreed shape: money as a 2-decimal string, whole-number pending count,
 *     ISO times with a trailing Z, and an "asOf" that is the end of the latest file's Singapore day
 *   - the SQL is one grouped query on the requested accounts, counting only Completed money, and
 *     nothing is written to the audit log
 * The totals themselves are checked against a real PostgreSQL in
 * tests/integration/account-summaries.integration.test.js.
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { parseAccountIds, summaryItem, asOfFromFileDay } = require('../src/lib/account-summary');
const { SUMMARY_SQL, LATEST_FILE_DAY_SQL } = require('../src/routes/account-summaries');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const payloads = {
  agent: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  service: { client_id: 'internal', scope: 'crm/internal' },
};
const verifier = {
  verify: async (token) => {
    if (!payloads[token]) throw new Error('bad signature');
    return payloads[token];
  },
};

/** A fake database that records what was asked and answers with the given rows. */
function fakeDb({ rows = [], fileDay = null } = {}) {
  const queries = [];
  const audits = [];
  return {
    queries,
    audits,
    db: {
      withTransaction: async (fn) =>
        fn({
          query: async (sql, params) => {
            queries.push({ sql, params });
            if (/GROUP BY account_id/.test(sql)) return { rows };
            if (/FROM ingestion_batch/.test(sql)) return { rows: [{ file_day: fileDay }] };
            return { rows: [] };
          },
        }),
      writeAudit: async (tx, entry) => {
        audits.push(entry);
      },
    },
  };
}

async function withServer(fake, fn) {
  const app = createApp({ db: fake.db, verifier, checkActive: async () => true });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (body, token) => {
    const res = await fetch(`${base}/api/transactions/account-summaries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await fn(post);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const errorCode = (res) => res.body.error?.code ?? res.body.code;

// ---------- the request body ----------

test('1 to 100 UUIDs are accepted, lower-cased and without repeats', () => {
  assert.deepEqual(parseAccountIds({ accountIds: [A.toUpperCase(), A, B] }), [A, B]);
  assert.equal(parseAccountIds({ accountIds: Array.from({ length: 100 }, (_, i) => uuid(i)) }).length, 100);
});

test('an empty list, 101 IDs, or anything that is not a list of UUIDs is VALIDATION_FAILED', () => {
  const bad = [
    { accountIds: [] },
    { accountIds: Array.from({ length: 101 }, (_, i) => uuid(i)) },
    { accountIds: 'not a list' },
    { accountIds: [A, 'nope'] },
    { accountIds: [A, 42] },
    { accountIds: [A, null] },
    {},
    null,
    'text',
  ];
  for (const body of bad) {
    assert.throws(() => parseAccountIds(body), (err) => err.code === 'VALIDATION_FAILED', JSON.stringify(body)?.slice(0, 40));
  }
});

// ---------- the answer ----------

test('money always has 2 decimals, and the latest date is an ISO time with a trailing Z', () => {
  const row = { account_id: A, net_flow: '-150.25', pending_count: 1, last_transaction_date: new Date('2026-10-16T09:30:00Z') };
  assert.deepEqual(summaryItem(row), {
    accountId: A, netFlow: '-150.25', pendingCount: 1, lastTransactionDate: '2026-10-16T09:30:00Z',
  });
  assert.equal(summaryItem({ ...row, net_flow: '0' }).netFlow, '0.00');
  assert.equal(summaryItem({ ...row, net_flow: '100.1' }).netFlow, '100.10');
  assert.equal(summaryItem({ ...row, last_transaction_date: null }).lastTransactionDate, null);
  assert.equal(summaryItem({ ...row, pending_count: '3' }).pendingCount, 3);
});

test('asOf is 23:59:59 Singapore time on the file day, as UTC', () => {
  assert.equal(asOfFromFileDay('20261016'), '2026-10-16T15:59:59Z');
  assert.equal(asOfFromFileDay('20261231'), '2026-12-31T15:59:59Z');
  assert.equal(asOfFromFileDay('20280229'), '2028-02-29T15:59:59Z');
});

test('asOf is null when there is no usable file day', () => {
  for (const day of [null, undefined, '', '2026101', '20261399', '20270229', 'abcdefgh']) {
    assert.equal(asOfFromFileDay(day), null, String(day));
  }
});

// ---------- the endpoint ----------

test('only a service token is accepted: 401 without a token, 403 for an Agent or an Admin', async () => {
  const fake = fakeDb();
  await withServer(fake, async (post) => {
    assert.equal((await post({ accountIds: [A] })).status, 401);
    assert.equal((await post({ accountIds: [A] }, 'tampered')).status, 401);
    const agent = await post({ accountIds: [A] }, 'agent');
    assert.equal(agent.status, 403);
    assert.equal(errorCode(agent), 'FORBIDDEN');
    assert.equal((await post({ accountIds: [A] }, 'admin')).status, 403);
  });
  assert.equal(fake.queries.length, 0, 'nothing was queried for a refused caller');
});

test('a service token gets the totals and asOf, in the agreed shape', async () => {
  const fake = fakeDb({
    rows: [{ account_id: A, net_flow: '-150.25', pending_count: 1, last_transaction_date: new Date('2026-10-16T09:30:00Z') }],
    fileDay: '20261016',
  });
  await withServer(fake, async (post) => {
    const res = await post({ accountIds: [A, B] }, 'service');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      items: [{ accountId: A, netFlow: '-150.25', pendingCount: 1, lastTransactionDate: '2026-10-16T09:30:00Z' }],
      asOf: '2026-10-16T15:59:59Z',
    });
  });
});

test('an account with no transactions is simply not in items', async () => {
  const fake = fakeDb({ rows: [], fileDay: '20261016' });
  await withServer(fake, async (post) => {
    const res = await post({ accountIds: [A] }, 'service');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items, []);
  });
});

test('asOf is null before any file has been ingested successfully', async () => {
  await withServer(fakeDb({ rows: [], fileDay: null }), async (post) => {
    assert.equal((await post({ accountIds: [A] }, 'service')).body.asOf, null);
  });
});

test('an empty list or 101 IDs is 400 VALIDATION_FAILED, before any query', async () => {
  const fake = fakeDb();
  await withServer(fake, async (post) => {
    for (const accountIds of [[], Array.from({ length: 101 }, (_, i) => uuid(i)), ['nope']]) {
      const res = await post({ accountIds }, 'service');
      assert.equal(res.status, 400);
      assert.equal(errorCode(res), 'VALIDATION_FAILED');
    }
  });
  assert.equal(fake.queries.length, 0);
});

test('one grouped query on the requested accounts, nothing is audited, and no raw rows are returned', async () => {
  const fake = fakeDb({ rows: [], fileDay: null });
  await withServer(fake, async (post) => {
    await post({ accountIds: [A.toUpperCase(), A, B] }, 'service');
  });
  const summaryQueries = fake.queries.filter((q) => /GROUP BY account_id/.test(q.sql));
  assert.equal(summaryQueries.length, 1);
  assert.deepEqual(summaryQueries[0].params, [[A, B]], 'the IDs are a parameter, lower-case and without repeats');
  assert.equal(fake.audits.length, 0, 'only totals leave this service, so there is no audit entry');
});

test('the SQL counts only Completed money and only Pending rows as pending', () => {
  assert.match(SUMMARY_SQL, /account_id = ANY\(\$1::uuid\[\]\)/);
  assert.match(SUMMARY_SQL, /status = 'Completed' AND transaction_type = 'Deposit' THEN amount/);
  assert.match(SUMMARY_SQL, /status = 'Completed' AND transaction_type = 'Withdrawal' THEN -amount/);
  assert.match(SUMMARY_SQL, /FILTER \(WHERE status = 'Pending'\)/);
  assert.doesNotMatch(SUMMARY_SQL, /SELECT \*/);
  assert.match(LATEST_FILE_DAY_SQL, /status IN \('Successful', 'PartiallySuccessful'\)/);
});
