'use strict';
/**
 * Tests the client transaction summary: the Singapore-day window and money sums (src/lib/summary.js)
 * and the handler (src/routes/transactions.js, summary). Checks:
 *   - the window is the last N Singapore days, with a start at 16:00Z the evening before
 *   - money is added as exact cents, never as floats, and every day appears, with "0.00" where empty
 *   - the query is one aggregate, the client and window are parameters, and only Completed counts
 *   - bad input is refused before any query, a client that is not the Agent's is FORBIDDEN, nothing is audited
 *   - each successful read writes one Read audit entry on the client, in the same transaction
 * No real database or client-service is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { singaporeWindow, toCents, fromCents, buildSummary } = require('../src/lib/summary');
const { createTransactionRoutes } = require('../src/routes/transactions');

const AGENT = { userId: '22222222-2222-4222-8222-222222222222' };
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
// 10:00 on 17 Oct 2026 in Singapore
const NOW = new Date('2026-10-17T02:00:00Z');

test('the window is the last N Singapore days, from the start of the first to the end of today', () => {
  const w = singaporeWindow(NOW, 3);
  assert.deepEqual(w.dates, ['2026-10-15', '2026-10-16', '2026-10-17']);
  assert.equal(w.from.toISOString(), '2026-10-14T16:00:00.000Z');
  assert.equal(w.to.toISOString(), '2026-10-17T15:59:59.999Z');
});

test('just after midnight in Singapore it is already the next day, though UTC is still the day before', () => {
  const w = singaporeWindow(new Date('2026-10-16T16:30:00Z'), 1);
  assert.deepEqual(w.dates, ['2026-10-17']);
  assert.equal(w.from.toISOString(), '2026-10-16T16:00:00.000Z');
});

test('the window crosses month and year ends', () => {
  const w = singaporeWindow(new Date('2027-01-02T04:00:00Z'), 4);
  assert.deepEqual(w.dates, ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});

test('money converts to exact cents and back, including negatives and short decimals', () => {
  assert.equal(toCents('1500.00'), 150000n);
  assert.equal(toCents('0.05'), 5n);
  assert.equal(toCents('12'), 1200n);
  assert.equal(toCents('9999999999999.99'), 999999999999999n);
  assert.equal(fromCents(150000n), '1500.00');
  assert.equal(fromCents(5n), '0.05');
  assert.equal(fromCents(-5n), '-0.05');
  assert.equal(fromCents(0n), '0.00');
  assert.throws(() => toCents('abc'));
});

test('sums are exact where floats would drift, and net flow is deposits minus withdrawals', () => {
  const s = buildSummary(
    [
      { day: '2026-10-16', transaction_type: 'Deposit', total: '0.10' },
      { day: '2026-10-17', transaction_type: 'Deposit', total: '0.20' },
      { day: '2026-10-17', transaction_type: 'Withdrawal', total: '0.40' },
    ],
    ['2026-10-16', '2026-10-17'],
  );
  assert.equal(s.totalDeposits, '0.30'); // 0.1 + 0.2 is 0.30000000000000004 as floats
  assert.equal(s.totalWithdrawals, '0.40');
  assert.equal(s.netFlow, '-0.10');
});

test('every day of the window appears, empty days are 0.00, and a day outside the window is ignored', () => {
  const s = buildSummary(
    [
      { day: '2026-10-17', transaction_type: 'Deposit', total: '5.00' },
      { day: '2026-09-01', transaction_type: 'Deposit', total: '999.00' },
    ],
    ['2026-10-16', '2026-10-17'],
  );
  assert.deepEqual(s.daily, [
    { date: '2026-10-16', deposits: '0.00', withdrawals: '0.00' },
    { date: '2026-10-17', deposits: '5.00', withdrawals: '0.00' },
  ]);
  assert.equal(s.totalDeposits, '5.00');
});

test('no transactions at all gives zeros', () => {
  const s = buildSummary([], ['2026-10-17']);
  assert.deepEqual([s.totalDeposits, s.totalWithdrawals, s.netFlow], ['0.00', '0.00', '0.00']);
});

// ---------------------------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------------------------

function fakeDb(rows = []) {
  const calls = [];
  const audits = [];
  return {
    calls,
    audits,
    withTransaction: async (fn) => fn({ query: async (sql, params) => (calls.push({ sql, params }), { rows }) }),
    writeAudit: async (tx, entry) => {
      assert.equal(typeof tx.query, 'function', 'the audit entry is written with the transaction');
      audits.push(entry);
    },
  };
}
const allow = (answer) => ({ canViewClient: async (...args) => (typeof answer === 'function' ? answer(...args) : answer) });

async function run(db, access, { clientId = CLIENT, query = {} } = {}) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db, clientAccess: access, now: () => NOW }).summary(
    { params: { clientId }, query, user: AGENT },
    res,
  );
  return res.body;
}

test('the default is 30 days, with the totals and every day in the reply', async () => {
  const db = fakeDb([
    { day: '2026-10-16', transaction_type: 'Deposit', total: '223.87' },
    { day: '2026-10-16', transaction_type: 'Withdrawal', total: '148.96' },
  ]);
  const body = await run(db, allow(true));
  assert.equal(body.days, 30);
  assert.equal(body.daily.length, 30);
  assert.equal(body.daily[28].date, '2026-10-16');
  assert.deepEqual(body.daily[28], { date: '2026-10-16', deposits: '223.87', withdrawals: '148.96' });
  assert.deepEqual([body.totalDeposits, body.totalWithdrawals, body.netFlow], ['223.87', '148.96', '74.91']);
  assert.equal(body.to, '2026-10-17T15:59:59.999Z');
  assert.equal(body.from, '2026-09-17T16:00:00.000Z');
});

test('one aggregate query: the client and window are parameters, and only Completed counts', async () => {
  const db = fakeDb();
  await run(db, allow(true), { clientId: CLIENT.toUpperCase(), query: { days: '7' } });
  assert.equal(db.calls.length, 1);
  const { sql, params } = db.calls[0];
  assert.match(sql, /GROUP BY 1, 2/);
  assert.match(sql, /status = 'Completed'/);
  assert.match(sql, /Asia\/Singapore/);
  assert.match(sql, /client_id = \$1 AND status = 'Completed' AND date >= \$2 AND date <= \$3\s+GROUP BY/);
  assert.equal(params[0], CLIENT);
  assert.equal(params[1].toISOString(), '2026-10-10T16:00:00.000Z');
  assert.equal(params[2].toISOString(), '2026-10-17T15:59:59.999Z');
  assert.ok(!sql.includes(CLIENT));
});

test('an account filter is added as a parameter, in lower case', async () => {
  const db = fakeDb();
  await run(db, allow(true), { query: { accountId: ACCOUNT.toUpperCase() } });
  assert.match(db.calls[0].sql, /AND account_id = \$4\s+GROUP BY/);
  assert.equal(db.calls[0].params[3], ACCOUNT);
});

test('the read is logged on the client, attributed to the Agent', async () => {
  const db = fakeDb();
  await run(db, allow(true), { clientId: CLIENT.toUpperCase() });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: CLIENT, agentId: AGENT.userId, afterValue: { resource: 'client-transactions-summary' } }]);
});

test('the access check is asked about the client for this Agent', async () => {
  const asked = [];
  await run(fakeDb(), allow((user, id) => (asked.push([user.userId, id]), true)));
  assert.deepEqual(asked, [[AGENT.userId, CLIENT]]);
});

test('a client that is not the Agent\'s is FORBIDDEN, with no query and nothing logged', async () => {
  const db = fakeDb();
  await assert.rejects(run(db, allow(false)), { code: 'FORBIDDEN' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('bad input is VALIDATION_FAILED before the check or the database', async () => {
  const cases = [
    { clientId: 'nope' },
    { query: { days: '0' } },
    { query: { days: '91' } },
    { query: { days: '1.5' } },
    { query: { days: 'x' } },
    { query: { accountId: 'nope' } },
    { query: { page: '2' } },
    { query: { clientId: CLIENT } },
  ];
  for (const c of cases) {
    const db = fakeDb();
    let asked = 0;
    await assert.rejects(run(db, allow(() => (asked += 1, true)), c), { code: 'VALIDATION_FAILED' }, JSON.stringify(c));
    assert.equal(asked, 0);
    assert.equal(db.calls.length, 0);
  }
});

test('a client-service outage is passed on, with nothing read or logged', async () => {
  const db = fakeDb();
  const outage = Object.assign(new Error('down'), { code: 'DEPENDENCY_UNAVAILABLE' });
  await assert.rejects(run(db, allow(() => { throw outage; })), { code: 'DEPENDENCY_UNAVAILABLE' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('if the audit entry cannot be written the summary fails and nothing is returned', async () => {
  const db = fakeDb();
  db.writeAudit = async () => { throw new Error('audit down'); };
  await assert.rejects(run(db, allow(true)), /audit down/);
});
