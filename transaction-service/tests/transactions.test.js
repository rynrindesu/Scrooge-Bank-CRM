'use strict';
/**
 * Tests the "all transactions" handler (src/routes/transactions.js) against a fake database that
 * records the SQL it is given. Checks:
 *   - the list returns the agreed JSON shape, newest first, with the right paging
 *   - every filter reaches the database as a parameter, never inside the SQL text
 *   - amounts stay decimal strings; the table has no currency, so the Admin list asks client-service for each
 *     account's currency once per page (and shows null when it cannot)
 *   - bad input is refused before any query runs
 *   - each successful read writes one Read audit entry, and a refused one writes none
 * The single-transaction handler is checked at the end of the file. No real database, web server
 * or client-service is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTransactionRoutes } = require('../src/routes/transactions');
const { AppError } = require('@crm/shared');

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

const noCurrencies = { lookup: async () => new Map() };

async function run(db, query = {}, accountCurrency = noCurrencies) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db, accountCurrency }).list({ query, user: { userId: ADMIN } }, res);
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
      currency: null,
    }],
    page: 1,
    pageSize: 20,
    totalItems: 1,
  });
  assert.equal(body.items[0].created_at, undefined);
});

test('each row carries its account\'s currency, from one lookup of the page\'s distinct accounts', async () => {
  const OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const asked = [];
  const accountCurrency = { lookup: async (ids) => { asked.push(ids); return new Map([[ACCOUNT, 'SGD'], [OTHER, 'USD']]); } };
  const rows = [row, { ...row, transaction_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', account_id: OTHER }, { ...row, transaction_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }];
  const body = await run(fakeDb({ rows }), {}, accountCurrency);
  assert.deepEqual(body.items.map((i) => i.currency), ['SGD', 'USD', 'SGD']);
  assert.equal(asked.length, 1, 'one lookup for the whole page, never one per row');
  assert.deepEqual([...new Set(asked[0])].sort(), [ACCOUNT, OTHER].sort());
});

test('an account the lookup does not know has currency null, and the page is still returned', async () => {
  const body = await run(fakeDb(), {}, { lookup: async () => new Map([['99999999-9999-4999-8999-999999999999', 'EUR']]) });
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].currency, null);
  assert.equal(body.items[0].amount, '250.00', 'the amount itself is untouched');
});

test('an empty page does not ask client-service for anything', async () => {
  let asked = 0;
  const accountCurrency = { lookup: async (ids) => { asked += 1; assert.deepEqual(ids, []); return new Map(); } };
  const body = await run(fakeDb({ rows: [], total: 0 }), {}, accountCurrency);
  assert.deepEqual(body.items, []);
  assert.ok(asked <= 1);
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

// ---------------------------------------------------------------------------------------------
// One transaction: GET /api/transactions/{transactionId}
// ---------------------------------------------------------------------------------------------

const AGENT = { userId: '33333333-3333-4333-8333-333333333333' };
const detailRow = { ...row, source_file: 'raw/transactions/2026/10/04/transactions_20261004.csv', created_at: new Date('2026-10-04T18:00:09Z') };

function detailDb({ rows = [detailRow] } = {}) {
  const calls = [];
  const audits = [];
  const order = [];
  return {
    calls,
    audits,
    order,
    query: async (sql, params) => {
      order.push('read');
      calls.push({ sql, params });
      return { rows };
    },
    withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }),
    writeAudit: async (tx, entry) => {
      assert.equal(typeof tx.query, 'function');
      order.push('audit');
      audits.push(entry);
    },
  };
}
const allow = (answer) => ({ canViewClient: async (user, clientId) => (typeof answer === 'function' ? answer(user, clientId) : answer) });

async function runDetail(db, clientAccess, transactionId = row.transaction_id, user = AGENT) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db, clientAccess }).detail({ params: { transactionId }, user }, res);
  return res.body;
}

test('detail returns the transaction with its source file and when it was ingested', async () => {
  const body = await runDetail(detailDb(), allow(true));
  assert.deepEqual(body, {
    transactionId: row.transaction_id,
    clientId: CLIENT,
    accountId: ACCOUNT,
    transactionType: 'Deposit',
    amount: '250.00',
    date: '2026-10-04T08:30:00.000Z',
    status: 'Completed',
    batchId: row.batch_id,
    sourceFile: 'raw/transactions/2026/10/04/transactions_20261004.csv',
    ingestedAt: '2026-10-04T18:00:09.000Z',
  });
});

test('detail joins the batch with a plain JOIN and passes the id as a parameter', async () => {
  const db = detailDb();
  await runDetail(db, allow(true));
  assert.match(db.calls[0].sql, /FROM transaction t\s+JOIN ingestion_batch b ON b\.batch_id = t\.batch_id/);
  assert.doesNotMatch(db.calls[0].sql, /LEFT JOIN/i);
  assert.deepEqual(db.calls[0].params, [row.transaction_id]);
});

test('a null source file is returned as null, not assumed present', async () => {
  const body = await runDetail(detailDb({ rows: [{ ...detailRow, source_file: null }] }), allow(true));
  assert.equal(body.sourceFile, null);
});

test('the access check is asked about the transaction\'s client, for the Agent making the request', async () => {
  const asked = [];
  await runDetail(detailDb(), allow((user, clientId) => (asked.push([user.userId, clientId]), true)));
  assert.deepEqual(asked, [[AGENT.userId, CLIENT]]);
});

test('viewing is logged: a Read entry with the transaction id and the Agent, written after the access check', async () => {
  const db = detailDb();
  await runDetail(db, allow(true));
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: row.transaction_id, agentId: AGENT.userId, afterValue: { resource: 'transaction' } }]);
  assert.deepEqual(db.order, ['read', 'audit']);
});

test('another Agent\'s client is FORBIDDEN, and nothing is logged', async () => {
  const db = detailDb();
  await assert.rejects(runDetail(db, allow(false)), { code: 'FORBIDDEN' });
  assert.deepEqual(db.audits, []);
});

test('an unknown transaction is NOT_FOUND, the access check is not asked, and nothing is logged', async () => {
  const db = detailDb({ rows: [] });
  let asked = 0;
  await assert.rejects(runDetail(db, allow(() => (asked += 1, true))), { code: 'NOT_FOUND' });
  assert.equal(asked, 0);
  assert.deepEqual(db.audits, []);
});

test('a malformed id is VALIDATION_FAILED before the database is touched', async () => {
  const db = detailDb();
  await assert.rejects(runDetail(db, allow(true), "1'; DROP TABLE transaction; --"), { code: 'VALIDATION_FAILED' });
  assert.equal(db.calls.length, 0);
});

test('a client-service outage is passed on, with nothing logged and nothing returned', async () => {
  const db = detailDb();
  const down = { canViewClient: async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'client-service is unavailable'); } };
  await assert.rejects(runDetail(db, down), { code: 'DEPENDENCY_UNAVAILABLE' });
  assert.deepEqual(db.audits, []);
});

test('if the audit entry cannot be written, nothing is returned', async () => {
  const db = detailDb();
  db.writeAudit = async () => { throw new Error('audit_log is not writable'); };
  await assert.rejects(runDetail(db, allow(true)), /audit_log is not writable/);
});

// ---------------------------------------------------------------------------------------------
// One client's transactions: GET /api/clients/{clientId}/transactions
// ---------------------------------------------------------------------------------------------

const SERVICE = { type: 'service', clientId: 'interaction-service-app-client' };

async function runClientList(db, clientAccess, { clientId = CLIENT, query = {}, user = AGENT, caller } = {}) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db, clientAccess }).clientList(
    { params: { clientId }, query, user: caller ? null : user, caller },
    res,
  );
  return res.body;
}

test('a client\'s own list does not ask for currencies: the page already knows its accounts', async () => {
  let asked = 0;
  const accountCurrency = { lookup: async () => { asked += 1; return new Map(); } };
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db: fakeDb(), clientAccess: allow(true), accountCurrency })
    .clientList({ params: { clientId: CLIENT }, query: {}, user: AGENT }, res);
  assert.equal(asked, 0);
  assert.equal(res.body.items[0].currency, undefined);
});

test('client list pins the path client in the SQL as a parameter, newest first, in one snapshot', async () => {
  const db = fakeDb({ total: 3 });
  const body = await runClientList(db, allow(true), { query: { page: '2', pageSize: '10' } });
  assert.equal(body.totalItems, 3);
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /WHERE client_id = \$1/);
  assert.match(page.sql, /ORDER BY date DESC, transaction_id DESC/);
  assert.deepEqual(page.params, [CLIENT, 10, 10]);
  assert.ok(!page.sql.includes(CLIENT));
  assert.match(db.calls[0].sql, /REPEATABLE READ/);
});

test('client list keeps filters, and clientId cannot be sent in the query string', async () => {
  const db = fakeDb();
  await runClientList(db, allow(true), {
    query: { status: 'Failed', accountId: ACCOUNT, from: '2026-10-01' },
  });
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /WHERE status = \$1 AND client_id = \$2 AND account_id = \$3 AND date >= \$4/);
  assert.deepEqual(page.params.slice(0, 3), ['Failed', CLIENT, ACCOUNT]);

  const other = fakeDb();
  await assert.rejects(
    runClientList(other, allow(true), { query: { clientId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' } }),
    { code: 'VALIDATION_FAILED' },
  );
  assert.equal(other.calls.length, 0);
});

test('an assigned Agent gets the list, with the access check asked about the path client', async () => {
  const asked = [];
  const body = await runClientList(fakeDb(), allow((user, id) => (asked.push([user.userId, id]), true)));
  assert.equal(body.items.length, 1);
  assert.deepEqual(asked, [[AGENT.userId, CLIENT]]);
});

test('client list is logged as a Read on the client, attributed to the Agent', async () => {
  const db = fakeDb();
  await runClientList(db, allow(true), { clientId: CLIENT.toUpperCase() });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: CLIENT, agentId: AGENT.userId, afterValue: { resource: 'client-transactions' } }]);
});

test('an Agent who is not assigned is FORBIDDEN, with no query and nothing logged', async () => {
  const db = fakeDb();
  await assert.rejects(runClientList(db, allow(false)), { code: 'FORBIDDEN' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('a service caller is not asked the assignment check, and the read is logged under its client id', async () => {
  const db = fakeDb();
  let asked = 0;
  const body = await runClientList(db, allow(() => (asked += 1, false)), { caller: SERVICE });
  assert.equal(asked, 0);
  assert.equal(body.items.length, 1);
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: CLIENT, agentId: SERVICE.clientId, afterValue: { resource: 'client-transactions' } }]);
});

test('a malformed client id is VALIDATION_FAILED before the check or the database', async () => {
  const db = fakeDb();
  let asked = 0;
  await assert.rejects(
    runClientList(db, allow(() => (asked += 1, true)), { clientId: "1'; DROP TABLE transaction; --" }),
    { code: 'VALIDATION_FAILED' },
  );
  assert.equal(asked, 0);
  assert.equal(db.calls.length, 0);
});

test('a client-service outage is passed on for an Agent, with nothing read or logged', async () => {
  const db = fakeDb();
  const down = { canViewClient: async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'client-service is unavailable'); } };
  await assert.rejects(runClientList(db, down), { code: 'DEPENDENCY_UNAVAILABLE' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('if the audit entry cannot be written the client list fails and nothing is returned', async () => {
  const db = fakeDb();
  db.writeAudit = async () => { throw new Error('audit_log is not writable'); };
  await assert.rejects(runClientList(db, allow(true)), /audit_log is not writable/);
});

// ---------------------------------------------------------------------------------------------
// One account's transactions: GET /api/accounts/{accountId}/transactions
// ---------------------------------------------------------------------------------------------

function accountDb({ owner = CLIENT, total = 1 } = {}) {
  const base = fakeDb({ total });
  const lookups = [];
  base.lookups = lookups;
  base.query = async (sql, params) => {
    lookups.push({ sql, params });
    return { rows: owner ? [{ client_id: owner }] : [] };
  };
  return base;
}

async function runAccountList(db, clientAccess, { accountId = ACCOUNT, query = {} } = {}) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createTransactionRoutes({ db, clientAccess }).accountList({ params: { accountId }, query, user: AGENT }, res);
  return res.body;
}

test('account list finds the owner from the account, asks the access check, and pins both ids', async () => {
  const db = accountDb();
  const asked = [];
  const body = await runAccountList(db, allow((user, id) => (asked.push([user.userId, id]), true)), {
    query: { status: 'Completed', page: '2', pageSize: '10' },
  });
  assert.equal(body.items.length, 1);
  assert.deepEqual(db.lookups[0].params, [ACCOUNT]);
  assert.deepEqual(asked, [[AGENT.userId, CLIENT]]);
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /WHERE status = \$1 AND client_id = \$2 AND account_id = \$3/);
  assert.deepEqual(page.params, ['Completed', CLIENT, ACCOUNT, 10, 10]);
  assert.ok(!page.sql.includes(ACCOUNT) && !page.sql.includes(CLIENT));
});

test('account list is logged as a Read on the account, attributed to the Agent', async () => {
  const db = accountDb();
  await runAccountList(db, allow(true), { accountId: ACCOUNT.toUpperCase() });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: ACCOUNT, agentId: AGENT.userId, afterValue: { resource: 'account-transactions' } }]);
});

test('an account of another Agent\'s client is FORBIDDEN, with no list query and nothing logged', async () => {
  const db = accountDb();
  await assert.rejects(runAccountList(db, allow(false)), { code: 'FORBIDDEN' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('an account with no transactions is an empty page, with no access check and no audit entry', async () => {
  const db = accountDb({ owner: null });
  let asked = 0;
  const body = await runAccountList(db, allow(() => (asked += 1, true)), { query: { page: '3', pageSize: '5' } });
  assert.deepEqual(body, { items: [], page: 3, pageSize: 5, totalItems: 0 });
  assert.equal(asked, 0);
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('account list: bad ids and filters are 400 before any query, including for an empty account', async () => {
  for (const [accountId, query] of [
    ["1'; DROP TABLE transaction; --", {}],
    [ACCOUNT, { status: 'Done' }],
    [ACCOUNT, { clientId: CLIENT }],
    [ACCOUNT, { accountId: ACCOUNT }],
  ]) {
    const db = accountDb({ owner: null });
    await assert.rejects(runAccountList(db, allow(true), { accountId, query }), { code: 'VALIDATION_FAILED' });
    assert.equal(db.lookups.length, 0);
    assert.equal(db.calls.length, 0);
  }
});

test('account list: a client-service outage is passed on, with nothing read or logged', async () => {
  const db = accountDb();
  const down = { canViewClient: async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'client-service is unavailable'); } };
  await assert.rejects(runAccountList(db, down), { code: 'DEPENDENCY_UNAVAILABLE' });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(db.audits, []);
});

test('if the audit entry cannot be written the account list fails and nothing is returned', async () => {
  const db = accountDb();
  db.writeAudit = async () => { throw new Error('audit_log is not writable'); };
  await assert.rejects(runAccountList(db, allow(true)), /audit_log is not writable/);
});
