'use strict';
/**
 * Tests the "all transactions" handler (src/routes/transactions.js) against a fake database that
 * records the SQL it is given. Checks:
 *   - the list returns the agreed JSON shape, newest first, with the right paging
 *   - every filter reaches the database as a parameter, never inside the SQL text
 *   - amounts stay decimal strings, and there is no currency (the table has none)
 *   - bad input is refused before any query runs
 *   - each successful read writes one Read audit entry, and a refused one writes none
 * No real database or web server is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTransactionRoutes } = require('../src/routes/transactions');

const ADMIN = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const row = {
  transaction_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  client_id: CLIENT,
  account_id: ACCOUNT,
  transaction_type: 'Deposit',
  amount: '250.00',
  date: new Date('2026-10-04T08:30:00Z'),
  status: 'Completed',
  batch_id: '11111111-1111-4111-8111-111111111111',
  created_at: new Date(),
  updated_at: new Date(),
};

function fakeDb({ rows = [row], total = rows.length } = {}) {
  const calls = [];
  const audits = [];
  const answer = (sql, params) => {
    calls.push({ sql, params });
    if (/count\(\*\)/.test(sql)) return { rows: [{ count: total }] };
    return { rows: /^SET TRANSACTION/.test(sql) ? [] : rows };
  };
  return {
    calls,
    audits,
    withTransaction: async (fn) => fn({ query: async (sql, params) => answer(sql, params) }),
    writeAudit: async (tx, entry) => {
      assert.equal(typeof tx.query, 'function', 'the audit entry is written with the transaction');
      audits.push(entry);
    },
  };
}

async function run(db, query = {}) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db }).list({ query, user: { userId: ADMIN } }, res);
  return res.body;
}

test('the list has the agreed shape, with only the documented fields', async () => {
  const body = await run(fakeDb());
  assert.deepEqual(body, {
    items: [{
      transactionId: row.transaction_id,
      clientId: CLIENT,
      accountId: ACCOUNT,
      transactionType: 'Deposit',
      amount: '250.00',
      date: '2026-10-04T08:30:00.000Z',
      status: 'Completed',
      batchId: row.batch_id,
    }],
    page: 1,
    pageSize: 20,
    totalItems: 1,
  });
  assert.equal(body.items[0].currency, undefined);
  assert.equal(body.items[0].created_at, undefined);
});

test('amounts stay decimal strings, however the driver hands them over', async () => {
  const body = await run(fakeDb({ rows: [{ ...row, amount: '1234567890123.45' }, { ...row, amount: 0.1 }] }));
  assert.deepEqual(body.items.map((i) => i.amount), ['1234567890123.45', '0.1']);
});

test('newest transaction first, ties broken by id, paged with LIMIT and OFFSET in one snapshot', async () => {
  const db = fakeDb({ total: 95 });
  const body = await run(db, { page: '3', pageSize: '10' });
  assert.equal(body.totalItems, 95);
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /ORDER BY date DESC, transaction_id DESC/);
  assert.deepEqual(page.params.slice(-2), [10, 20]);
  assert.match(db.calls[0].sql, /REPEATABLE READ/);
});

test('every filter is a parameter, in a fixed order, and never part of the SQL text', async () => {
  const db = fakeDb();
  await run(db, {
    status: 'Failed',
    transactionType: 'Withdrawal',
    clientId: CLIENT.toUpperCase(),
    accountId: ACCOUNT,
    from: '2026-10-01',
    to: '2026-10-04',
  });
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(
    page.sql,
    /WHERE status = \$1 AND transaction_type = \$2 AND client_id = \$3 AND account_id = \$4 AND date >= \$5 AND date <= \$6/,
  );
  assert.deepEqual(page.params.slice(0, 4), ['Failed', 'Withdrawal', CLIENT, ACCOUNT]);
  assert.equal(page.params[4].toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(page.params[5].toISOString(), '2026-10-04T23:59:59.999Z');
  assert.ok(!/Failed|Withdrawal|aaaaaaaa|bbbbbbbb/.test(page.sql));
});

test('no filters gives no WHERE clause, and an empty result is an empty list', async () => {
  const db = fakeDb({ rows: [], total: 0 });
  const body = await run(db);
  assert.deepEqual(body, { items: [], page: 1, pageSize: 20, totalItems: 0 });
  assert.ok(!db.calls.some((c) => /WHERE/.test(c.sql)));
});

test('bad input is refused before the database is touched, and nothing is audited', async () => {
  const bad = [
    { status: 'Done' }, { transactionType: 'Refund' }, { clientId: 'nope' }, { accountId: "1' OR '1'='1" },
    { from: '2026-02-30' }, { pageSize: '101' }, { sort: 'asc' },
  ];
  for (const query of bad) {
    const db = fakeDb();
    await assert.rejects(run(db, query), { code: 'VALIDATION_FAILED' }, JSON.stringify(query));
    assert.equal(db.calls.length, 0);
    assert.deepEqual(db.audits, []);
  }
});

test('a successful read writes one Read audit entry for the Admin', async () => {
  const db = fakeDb();
  await run(db, { status: 'Completed' });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: 'transactions:list', agentId: ADMIN }]);
});

test('if the audit entry cannot be written the read fails and nothing is returned', async () => {
  const db = fakeDb();
  db.writeAudit = async () => {
    throw new Error('audit_log is not writable');
  };
  await assert.rejects(run(db), /audit_log is not writable/);
});
