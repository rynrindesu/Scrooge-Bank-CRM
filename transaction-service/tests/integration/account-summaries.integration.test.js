'use strict';
/**
 * Integration test of POST /api/transactions/account-summaries against a REAL PostgreSQL, with the
 * real migrations (including the summary index), through the real app (real HTTP, real shared
 * database layer).
 *
 * Everything is local. The database is a throwaway PostgreSQL 16 container that this test starts
 * and removes itself, reusing the ingestion Lambda's helper: a free random port on 127.0.0.1, data
 * in memory, never port 5432, and no connection to any PostgreSQL that is already running.
 * Nothing here calls AWS. Tokens are fakes.
 *
 * Checks what the unit tests can only fake: that the SQL runs and adds up the right money:
 *   - only Completed deposits minus Completed withdrawals count, Pending and Failed do not
 *   - pendingCount counts Pending only, and lastTransactionDate is the latest of every status
 *   - an account with no transactions, or one that was not asked for, is not in items
 *   - money is exact (0.10 + 0.20 is 0.30, and a 100.10 deposit and withdrawal give 0.00)
 *   - asOf is the end of the Singapore day of the newest Successful or PartiallySuccessful file,
 *     whatever order the batches ran in, and a Failed batch never counts
 *   - nothing is written to the audit log
 *
 * THE audit_log TABLE BELOW IS A TEST-ONLY STAND-IN for the database team's table, which
 * infrastructure/sql/setup-schemas.sql creates (a service migration must not).
 *
 * Needs Docker running (and the postgres image, pulled on first use).
 *   npm run test:integration --workspace transaction-service
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shared = require('@crm/shared');
const { resetConfigForTests } = require('@crm/shared/config');
const { createApp } = require('../../src/app');
const {
  startIsolatedPostgres,
  containerExists,
} = require('../../lambdas/ingestion/tests/integration-db/isolated-postgres');

const MIGRATIONS = path.resolve(__dirname, '../../migrations');
const ENV_NAMES = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SCHEMA', 'DB_SECRET_ARN', 'DB_SECRET_JSON', 'DB_POOL_MAX', 'DB_SSL',
  'COGNITO_SERVICE_CLIENT_IDS'];

const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const acct = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const batchId = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const txId = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MIXED = acct(1);
const ZERO = acct(2);
const PENDING_ONLY = acct(3);
const NO_TRANSACTIONS = acct(4);
const NOT_ASKED = acct(5);
const DECIMALS = acct(6);

// Newest file day among the Successful and PartiallySuccessful batches is 2026-10-03, though the batch
// for 2026-10-02 ran later. A Failed batch with a later file day (10-10) must not count.
const BATCHES = [
  { id: batchId(1), start: '2026-10-01T18:00:00Z', status: 'Successful', file: 'raw/transactions/2026/10/01/transactions_20261001.csv' },
  { id: batchId(2), start: '2026-10-03T18:00:00Z', status: 'PartiallySuccessful', file: 'raw/transactions/2026/10/03/transactions_20261003.csv' },
  { id: batchId(3), start: '2026-10-05T18:00:00Z', status: 'Successful', file: 'raw/transactions/2026/10/02/transactions_20261002.csv' },
  { id: batchId(4), start: '2026-10-11T18:00:00Z', status: 'Failed', file: 'raw/transactions/2026/10/10/transactions_20261010.csv' },
];

// [account, type, amount, status, date]
const TRANSACTIONS = [
  [MIXED, 'Deposit', '500.00', 'Completed', '2026-10-01T02:00:00Z'],
  [MIXED, 'Withdrawal', '150.25', 'Completed', '2026-10-02T03:00:00Z'],
  [MIXED, 'Deposit', '999.99', 'Pending', '2026-10-03T04:00:00Z'],
  [MIXED, 'Withdrawal', '1.00', 'Failed', '2026-10-01T05:00:00Z'],
  [MIXED, 'Withdrawal', '5.00', 'Pending', '2026-10-02T06:00:00Z'],
  [ZERO, 'Deposit', '100.10', 'Completed', '2026-10-01T02:00:00Z'],
  [ZERO, 'Withdrawal', '100.10', 'Completed', '2026-10-02T02:00:00Z'],
  [PENDING_ONLY, 'Deposit', '20.00', 'Pending', '2026-10-04T02:00:00Z'],
  [NOT_ASKED, 'Deposit', '1.00', 'Completed', '2026-10-01T02:00:00Z'],
  [DECIMALS, 'Deposit', '0.10', 'Completed', '2026-10-01T02:00:00Z'],
  [DECIMALS, 'Deposit', '0.20', 'Completed', '2026-10-01T03:00:00Z'],
];

const payloads = {
  agent: { sub: '33333333-3333-4333-8333-333333333333', iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
  admin: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  service: { client_id: 'internal', scope: 'crm/internal' },
};
const verifier = {
  verify: async (token) => {
    if (!payloads[token]) throw new Error('bad signature');
    return payloads[token];
  },
};

let dbServer;
let savedEnv;
let httpServer;
let post;

test.before(async () => {
  dbServer = await startIsolatedPostgres();

  savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    DB_HOST: dbServer.host,
    DB_PORT: String(dbServer.port),
    DB_NAME: 'postgres',
    DB_SCHEMA: 'transactions',
    DB_SECRET_ARN: 'local:DB_SECRET_JSON',
    DB_SECRET_JSON: JSON.stringify({ username: 'postgres', password: 'unused-with-trust-auth' }),
    DB_POOL_MAX: '2',
    COGNITO_SERVICE_CLIENT_IDS: 'internal',
  });
  delete process.env.DB_SSL;
  resetConfigForTests();

  // The real migrations, in order. (In AWS the schema comes from the database team's setup SQL.)
  await shared.query('CREATE SCHEMA transactions');
  const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(files.includes('003_create_account_summary_index.sql'), 'the summary index migration is found');
  for (const file of files) await shared.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
  await shared.query(`
    CREATE TABLE transactions.audit_log (
      log_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      crud_action text NOT NULL,
      entity_id text NOT NULL,
      attribute_name text,
      before_value text,
      after_value text,
      agent_id text NOT NULL,
      date_time timestamptz NOT NULL DEFAULT now())`);

  for (const b of BATCHES) {
    await shared.query(
      `INSERT INTO ingestion_batch (batch_id, source_file, start_time, end_time, status, records_processed,
         records_accepted, records_rejected, rejection_details, error_message, triggered_by, checksum)
       VALUES ($1, $2, $3, $3::timestamptz + interval '6 seconds', $4, 0, 0, 0, '[]'::jsonb, NULL, 'EventDriven', NULL)`,
      [b.id, b.file, b.start, b.status],
    );
  }
  let n = 0;
  for (const [account, type, amount, status, date] of TRANSACTIONS) {
    n += 1;
    await shared.query(
      `INSERT INTO transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [txId(n), CLIENT, account, type, amount, date, status, BATCHES[0].id],
    );
  }

  // The real app and the real shared database layer. Only the token check is faked.
  const app = createApp({ db: shared, verifier, checkActive: async () => true });
  httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  post = async (body, token = 'service') => {
    const res = await fetch(`${base}/api/transactions/account-summaries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
});

test.after(async () => {
  if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
  await shared.closePool();
  for (const [name, value] of Object.entries(savedEnv || {})) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetConfigForTests();
  if (dbServer) {
    const { containerName } = dbServer;
    dbServer.stop();
    assert.equal(containerExists(containerName), false, 'the PostgreSQL container is gone');
  }
});

const byAccount = (res) => Object.fromEntries(res.body.items.map((item) => [item.accountId, item]));

test('the database really is the local throwaway one, and the summary index was created by the migration', async () => {
  assert.notEqual(dbServer.port, 5432);
  assert.equal(dbServer.host, '127.0.0.1');
  const { rows } = await shared.query(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'transactions' AND indexname = 'transaction_account_summary_idx'`,
  );
  assert.equal(rows.length, 1);
  assert.match(rows[0].indexdef, /\(account_id\) INCLUDE \(status, transaction_type, amount, date\)/);
});

test('only Completed money counts: deposits minus withdrawals, ignoring Pending and Failed', async () => {
  const res = await post({ accountIds: [MIXED] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, [
    { accountId: MIXED, netFlow: '349.75', pendingCount: 2, lastTransactionDate: '2026-10-03T04:00:00Z' },
  ]);
});

test('pendingCount counts Pending only, and an account with only Pending rows has netFlow 0.00', async () => {
  const item = byAccount(await post({ accountIds: [PENDING_ONLY] }))[PENDING_ONLY];
  assert.deepEqual(item, {
    accountId: PENDING_ONLY, netFlow: '0.00', pendingCount: 1, lastTransactionDate: '2026-10-04T02:00:00Z',
  });
});

test('a 100.10 deposit and a 100.10 withdrawal give "0.00"', async () => {
  const item = byAccount(await post({ accountIds: [ZERO] }))[ZERO];
  assert.equal(item.netFlow, '0.00');
  assert.equal(item.pendingCount, 0);
});

test('money is exact: 0.10 + 0.20 is "0.30"', async () => {
  assert.equal(byAccount(await post({ accountIds: [DECIMALS] }))[DECIMALS].netFlow, '0.30');
});

test('an account with no transactions, or one that was not asked for, is not in items', async () => {
  const res = await post({ accountIds: [MIXED, NO_TRANSACTIONS, ZERO] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((i) => i.accountId).sort(), [MIXED, ZERO].sort());
  assert.equal((await post({ accountIds: [NO_TRANSACTIONS] })).body.items.length, 0);
});

test('asOf is the end of the Singapore day of the newest Successful or PartiallySuccessful file', async () => {
  // File days: 10-01 and 10-03 (PartiallySuccessful) and 10-02 (ran last). The Failed 10-10 file does not count.
  assert.equal((await post({ accountIds: [MIXED] })).body.asOf, '2026-10-03T15:59:59Z');
});

test('101 IDs and an empty list are 400, a user token is 403, and no token is 401', async () => {
  const many = Array.from({ length: 101 }, (_, i) => acct(100 + i));
  assert.equal((await post({ accountIds: many })).status, 400);
  assert.equal((await post({ accountIds: [] })).status, 400);
  assert.equal((await post({ accountIds: [MIXED] }, 'agent')).status, 403);
  assert.equal((await post({ accountIds: [MIXED] }, 'admin')).status, 403);
  const anonymous = await fetch(`http://127.0.0.1:${httpServer.address().port}/api/transactions/account-summaries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountIds: [MIXED] }),
  });
  assert.equal(anonymous.status, 401);
});

test('100 IDs at once is fine', async () => {
  const hundred = [MIXED, ...Array.from({ length: 99 }, (_, i) => acct(200 + i))];
  const res = await post({ accountIds: hundred });
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 1);
});

test('nothing was written to the audit log', async () => {
  const { rows } = await shared.query('SELECT count(*)::integer AS count FROM audit_log');
  assert.equal(rows[0].count, 0);
});
