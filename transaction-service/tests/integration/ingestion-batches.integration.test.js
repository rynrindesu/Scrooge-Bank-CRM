'use strict';
/**
 * Integration test of the ingestion batch history against a REAL PostgreSQL, with the real
 * migrations, through the real app (real HTTP, real shared database layer).
 *
 * Everything is local. The database is a throwaway PostgreSQL 16 container that this test
 * starts and removes itself, reusing the ingestion Lambda's helper: a free random port on
 * 127.0.0.1, data in memory, never port 5432, and no connection to any PostgreSQL that is
 * already running. Nothing here calls AWS. Tokens are fakes.
 *
 * Checks what the unit tests can only fake: that the SQL runs, the newest-first order, the
 * paging and the filters return the right rows, that jsonb comes back as an array, that
 * an attempt to inject SQL through a filter is refused, and that each successful read leaves a
 * "Read" entry in the audit log (and a refused one leaves none).
 *
 * THE audit_log TABLE BELOW IS A TEST-ONLY STAND-IN for the database team's table, which
 * infrastructure/sql/setup-schemas.sql creates (a service migration must not). It has the
 * columns the shared writeAudit() writes.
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
// The ingestion Lambda's own code for writing a batch, so this test checks the two halves together.
const {
  saveIngestionBatch,
  buildBatchSummary,
  buildFailedSummary,
  buildUnsupportedFileSummary,
  databaseFailureMessage,
} = require('../../lambdas/ingestion/src/db/ingestion-batch');
const {
  startIsolatedPostgres,
  containerExists,
} = require('../../lambdas/ingestion/tests/integration-db/isolated-postgres');

const MIGRATIONS = path.resolve(__dirname, '../../migrations');
const ENV_NAMES = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SCHEMA', 'DB_SECRET_ARN', 'DB_SECRET_JSON', 'DB_POOL_MAX', 'DB_SSL',
  'COGNITO_SERVICE_CLIENT_IDS'];

const id = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUM = 'a'.repeat(64);
const REJECTIONS = [
  { row: 3, transactionId: 'cccccccc-0000-4000-8000-000000000001', reasons: ['amount: must be greater than zero'] },
  { row: 8, transactionId: null, reasons: ['row: expected 7 fields but found 5'] },
];

// Newest first by start time is 4b, 4a (same time, so batch_id breaks the tie: b5 before b4), then 3, 2, 1.
const BATCHES = [
  { id: id(1), start: '2026-10-01T18:00:00Z', status: 'Successful', processed: 10, accepted: 10, rejected: 0,
    trigger: 'EventDriven', file: 'raw/transactions/2026/10/01/transactions_20261001.csv', checksum: SUM },
  { id: id(2), start: '2026-10-02T18:00:00Z', status: 'PartiallySuccessful', processed: 10, accepted: 8, rejected: 2,
    trigger: 'EventDriven', file: 'raw/transactions/2026/10/02/transactions_20261002.csv', checksum: 'b'.repeat(64),
    details: REJECTIONS },
  { id: id(3), start: '2026-10-03T18:00:00Z', status: 'Failed', processed: 0, accepted: 0, rejected: 0,
    trigger: 'EventDriven', file: null, checksum: null, error: 'SFTP connection failed' },
  { id: id(4), start: '2026-10-04T18:00:00Z', status: 'Successful', processed: 5, accepted: 5, rejected: 0,
    trigger: 'Admin', file: 'raw/transactions/2026/10/04/transactions_20261004.csv', checksum: 'c'.repeat(64) },
  { id: id(5), start: '2026-10-04T18:00:00Z', status: 'Failed', processed: 0, accepted: 0, rejected: 0,
    trigger: 'Admin', file: null, checksum: null, error: 'Unexpected processing error' },
];
const NEWEST_FIRST = [id(5), id(4), id(3), id(2), id(1)];

const payloads = {
  admin: { sub: '22222222-2222-4222-8222-222222222222', iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  agent: { sub: '33333333-3333-4333-8333-333333333333', iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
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
let call;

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
  assert.ok(files.length >= 2, 'the migrations are found');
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
       VALUES ($1, $2, $3, $3::timestamptz + interval '6 seconds', $4, $5, $6, $7, $8, $9, $10, $11)`,
      [b.id, b.file, b.start, b.status, b.processed, b.accepted, b.rejected,
        JSON.stringify(b.details || []), b.error || null, b.trigger, b.checksum],
    );
  }

  // The real app and the real shared database layer. Only the token check is faked.
  // client-service is not part of this test: the Agent in the token is assigned to CLIENT_A only.
  const clientAccess = {
    canViewClient: async (user, clientId) =>
      user.userId === payloads.agent.sub && clientId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  };
  const app = createApp({ db: shared, verifier, checkActive: async () => true, clientAccess });
  httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  call = async (pathAndQuery, token = 'admin') => {
    const res = await fetch(base + pathAndQuery, { headers: { Authorization: `Bearer ${token}` } });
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

const ids = (res) => res.body.items.map((item) => item.batchId);
const LIST = '/api/admin/ingestion-batches';

test('the database really is the local throwaway one', async () => {
  assert.notEqual(dbServer.port, 5432);
  assert.equal(dbServer.host, '127.0.0.1');
  const { rows } = await shared.query('SELECT current_schema() AS schema, inet_server_port() AS port');
  assert.equal(rows[0].schema, 'transactions');
  assert.equal(rows[0].port, 5432); // PostgreSQL's own port inside the container
});

test('the list returns every batch, newest first, with the tie broken by batch id', async () => {
  const res = await call(LIST);
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), NEWEST_FIRST);
  assert.deepEqual({ page: res.body.page, pageSize: res.body.pageSize, totalItems: res.body.totalItems },
    { page: 1, pageSize: 20, totalItems: 5 });
});

test('a list item has the agreed fields, ISO UTC times, and no rejection details', async () => {
  const item = (await call(LIST)).body.items.find((i) => i.batchId === id(2));
  assert.deepEqual(item, {
    batchId: id(2),
    sourceFile: 'raw/transactions/2026/10/02/transactions_20261002.csv',
    startTime: '2026-10-02T18:00:00.000Z',
    endTime: '2026-10-02T18:00:06.000Z',
    status: 'PartiallySuccessful',
    recordsProcessed: 10,
    recordsAccepted: 8,
    recordsRejected: 2,
    triggeredBy: 'EventDriven',
    errorMessage: null,
  });
});

test('paging returns the right slice and the full total', async () => {
  const page2 = await call(`${LIST}?pageSize=2&page=2`);
  assert.deepEqual(ids(page2), [id(3), id(2)]);
  assert.equal(page2.body.totalItems, 5);
  const page3 = await call(`${LIST}?pageSize=2&page=3`);
  assert.deepEqual(ids(page3), [id(1)]);
  const beyond = await call(`${LIST}?pageSize=2&page=9`);
  assert.deepEqual(beyond.body, { items: [], page: 9, pageSize: 2, totalItems: 5 });
});

test('the status filter returns only that status, with a matching total', async () => {
  const failed = await call(`${LIST}?status=Failed`);
  assert.deepEqual(ids(failed), [id(5), id(3)]);
  assert.equal(failed.body.totalItems, 2);
  assert.equal(failed.body.items.find((i) => i.batchId === id(3)).errorMessage, 'SFTP connection failed');
  assert.deepEqual(ids(await call(`${LIST}?status=PartiallySuccessful`)), [id(2)]);
});

test('from and to are inclusive: a date alone covers the whole day', async () => {
  assert.deepEqual(ids(await call(`${LIST}?from=2026-10-02&to=2026-10-03`)), [id(3), id(2)]);
  assert.deepEqual(ids(await call(`${LIST}?from=2026-10-04&to=2026-10-04`)), [id(5), id(4)]);
  // a timestamp bound is inclusive of that exact instant
  assert.deepEqual(ids(await call(`${LIST}?from=2026-10-03T18:00:00Z`)), [id(5), id(4), id(3)]);
  assert.deepEqual(ids(await call(`${LIST}?to=2026-10-01T18:00:00Z`)), [id(1)]);
});

test('filters combine', async () => {
  assert.deepEqual(ids(await call(`${LIST}?status=Successful&from=2026-10-02`)), [id(4)]);
  assert.deepEqual(ids(await call(`${LIST}?status=Failed&to=2026-10-03&pageSize=1`)), [id(3)]);
});

test('opening one batch returns its rejection details as a real array, and its checksum', async () => {
  const res = await call(`${LIST}/${id(2)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.checksum, 'b'.repeat(64));
  assert.deepEqual(res.body.rejectionDetails, REJECTIONS);
  assert.equal(res.body.recordsRejected, 2);
});

test('a failed run that never read its file has null file name and checksum, and an empty details list', async () => {
  const res = await call(`${LIST}/${id(3)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.sourceFile, null);
  assert.equal(res.body.checksum, null);
  assert.deepEqual(res.body.rejectionDetails, []);
  assert.equal(res.body.errorMessage, 'SFTP connection failed');
});

test('an unknown batch is 404 and a malformed id is 400', async () => {
  assert.equal((await call(`${LIST}/${id(99)}`)).status, 404);
  const bad = await call(`${LIST}/not-a-uuid`);
  assert.equal(bad.status, 400);
});

test('an Agent is refused', async () => {
  assert.equal((await call(LIST, 'agent')).status, 403);
});

test('SQL injection through a filter is refused and changes nothing', async () => {
  const attempts = [
    `${LIST}?status=${encodeURIComponent("Failed' OR '1'='1")}`,
    `${LIST}?status=${encodeURIComponent("Failed'; DROP TABLE ingestion_batch; --")}`,
    `${LIST}?from=${encodeURIComponent("2026-10-01'; DELETE FROM ingestion_batch; --")}`,
    `${LIST}/${encodeURIComponent("1'; DROP TABLE ingestion_batch; --")}`,
  ];
  for (const attempt of attempts) assert.equal((await call(attempt)).status, 400, attempt);
  const { rows } = await shared.query('SELECT count(*)::integer AS count FROM ingestion_batch');
  assert.equal(rows[0].count, 5);
});

const auditRows = async () =>
  (await shared.query('SELECT crud_action, entity_id, agent_id FROM audit_log ORDER BY date_time, log_id')).rows;

test('each successful read is audited: who looked, at what', async () => {
  const before = (await auditRows()).length;
  await call(`${LIST}?status=Failed`);
  await call(`${LIST}/${id(2)}`);
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [
    { crud_action: 'Read', entity_id: 'ingestion-batches:list', agent_id: payloads.admin.sub },
    { crud_action: 'Read', entity_id: id(2), agent_id: payloads.admin.sub },
  ]);
});

test('a refused or failed read leaves no audit entry', async () => {
  const before = (await auditRows()).length;
  await call(`${LIST}?status=Done`); // 400
  await call(`${LIST}/${id(99)}`); // 404
  await call(`${LIST}/not-a-uuid`); // 400
  await call(LIST, 'agent'); // 403
  assert.equal((await auditRows()).length, before);
});

test('batches written by the ingestion Lambda code are read back by the API, and both leave audit entries', async () => {
  const startTime = new Date('2026-11-01T18:00:03Z');
  const endTime = new Date('2026-11-01T18:00:09Z');
  const save = (batch) =>
    saveIngestionBatch({ triggeredBy: 'EventDriven', requestedBy: null, startTime, endTime, ...batch });

  const rejected = [{ row: 3, transactionId: 'dddddddd-0000-4000-8000-000000000001', reasons: ['amount: must be greater than zero'] }];
  const withRejections = await save({
    summary: buildBatchSummary({ accepted: [{ rowNumber: 1 }], rejected }),
    records: [],
    sourceFile: 'raw/transactions/2026/11/01/transactions_20261101.csv',
    checksum: 'e'.repeat(64),
  });
  const unsupported = await save({ summary: buildUnsupportedFileSummary('README.txt') });
  const dbDown = await save({
    summary: buildFailedSummary(databaseFailureMessage({ code: 'ECONNREFUSED' }, 'saving the transactions', 'generic')),
  });

  // The API shows them, with the failure reasons exactly as the Lambda stored them.
  const detail = await call(`${LIST}/${withRejections.batchId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.status, 'PartiallySuccessful');
  assert.deepEqual(detail.body.rejectionDetails, rejected);
  assert.equal(detail.body.startTime, '2026-11-01T18:00:03.000Z');

  const failed = await call(`${LIST}?status=Failed&from=2026-11-01&to=2026-11-01`);
  const messages = failed.body.items.map((item) => item.errorMessage).sort();
  assert.deepEqual(messages, [
    'The database could not be reached',
    'Unsupported file name or format: "README.txt". Expected transactions_YYYYMMDD.csv',
  ]);
  assert.ok(failed.body.items.every((item) => item.sourceFile === null));

  // One table holds both kinds of entry: the Lambda's Create for each batch, the API's Read for each look.
  const { rows } = await shared.query(
    "SELECT crud_action, entity_id, agent_id, after_value FROM audit_log WHERE entity_id = ANY($1) ORDER BY date_time, log_id",
    [[withRejections.batchId, unsupported.batchId, dbDown.batchId]],
  );
  const creates = rows.filter((r) => r.crud_action === 'Create');
  assert.deepEqual(creates.map((r) => r.agent_id), ['system:ingestion', 'system:ingestion', 'system:ingestion']);
  const afterValue = JSON.parse(creates.find((r) => r.entity_id === withRejections.batchId).after_value);
  assert.deepEqual(
    [afterValue.status, afterValue.recordsProcessed, afterValue.recordsRejected, afterValue.errorMessage],
    ['PartiallySuccessful', 2, 1, null],
  );
  assert.ok(rows.some((r) => r.crud_action === 'Read' && r.entity_id === withRejections.batchId), 'opening it was audited too');
});

// ---------------------------------------------------------------------------------------------
// All transactions: GET /api/admin/transactions
// ---------------------------------------------------------------------------------------------

const TXN = '/api/admin/transactions';
const tid = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CLIENT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLIENT_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACCOUNT_A1 = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const ACCOUNT_B1 = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';

// Newest first is 6, 5 and 4 (same instant, so the id breaks the tie), then 3, 2, 1.
const TRANSACTIONS = [
  { n: 1, client: CLIENT_A, account: ACCOUNT_A1, type: 'Deposit', amount: '0.10', date: '2026-10-01T09:00:00Z', status: 'Completed', batch: id(1) },
  { n: 2, client: CLIENT_A, account: ACCOUNT_A1, type: 'Withdrawal', amount: '1234567890123.45', date: '2026-10-02T09:00:00Z', status: 'Completed', batch: id(1) },
  { n: 3, client: CLIENT_B, account: ACCOUNT_B1, type: 'Deposit', amount: '500.00', date: '2026-10-03T09:00:00Z', status: 'Pending', batch: id(2) },
  { n: 4, client: CLIENT_B, account: ACCOUNT_B1, type: 'Withdrawal', amount: '75.50', date: '2026-10-04T09:00:00Z', status: 'Failed', batch: id(2) },
  { n: 5, client: CLIENT_A, account: ACCOUNT_A1, type: 'Deposit', amount: '10.00', date: '2026-10-04T09:00:00Z', status: 'Completed', batch: id(3) },
  { n: 6, client: CLIENT_B, account: ACCOUNT_B1, type: 'Deposit', amount: '20.00', date: '2026-10-04T09:00:00Z', status: 'Completed', batch: id(4) },
];
const NEWEST_FIRST_TXN = [tid(6), tid(5), tid(4), tid(3), tid(2), tid(1)];

let transactionsSeeded;
function seedTransactions() {
  transactionsSeeded ??= (async () => {
    for (const t of TRANSACTIONS) {
      await shared.query(
        `INSERT INTO transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tid(t.n), t.client, t.account, t.type, t.amount, t.date, t.status, t.batch],
      );
    }
  })();
  return transactionsSeeded;
}
const txIds = (res) => res.body.items.map((item) => item.transactionId);

test('all transactions: every client, newest first, ties broken by id, with the agreed fields', async () => {
  await seedTransactions();
  const res = await call(TXN);
  assert.equal(res.status, 200);
  assert.deepEqual(txIds(res), NEWEST_FIRST_TXN);
  assert.deepEqual({ page: res.body.page, pageSize: res.body.pageSize, totalItems: res.body.totalItems },
    { page: 1, pageSize: 20, totalItems: 6 });
  assert.deepEqual(res.body.items.find((i) => i.transactionId === tid(4)), {
    transactionId: tid(4),
    clientId: CLIENT_B,
    accountId: ACCOUNT_B1,
    transactionType: 'Withdrawal',
    amount: '75.50',
    date: '2026-10-04T09:00:00.000Z',
    status: 'Failed',
    batchId: id(2),
  });
  assert.equal(res.body.items.find((i) => i.transactionId === tid(5)).batchId, id(3));
});

test('amounts come back exactly, as strings', async () => {
  await seedTransactions();
  const amounts = Object.fromEntries((await call(TXN)).body.items.map((i) => [i.transactionId, i.amount]));
  assert.equal(amounts[tid(1)], '0.10');
  assert.equal(amounts[tid(2)], '1234567890123.45');
  assert.equal(amounts[tid(3)], '500.00');
});

test('all transactions: paging returns the right slice and the full total', async () => {
  await seedTransactions();
  assert.deepEqual(txIds(await call(`${TXN}?pageSize=4&page=1`)), [tid(6), tid(5), tid(4), tid(3)]);
  const page2 = await call(`${TXN}?pageSize=4&page=2`);
  assert.deepEqual(txIds(page2), [tid(2), tid(1)]);
  assert.equal(page2.body.totalItems, 6);
  assert.deepEqual((await call(`${TXN}?pageSize=4&page=9`)).body, { items: [], page: 9, pageSize: 4, totalItems: 6 });
});

test('all transactions: each filter returns only matching rows, with a matching total', async () => {
  await seedTransactions();
  assert.deepEqual(txIds(await call(`${TXN}?status=Completed`)), [tid(6), tid(5), tid(2), tid(1)]);
  assert.deepEqual(txIds(await call(`${TXN}?status=Pending`)), [tid(3)]);
  assert.deepEqual(txIds(await call(`${TXN}?transactionType=Withdrawal`)), [tid(4), tid(2)]);
  const byClient = await call(`${TXN}?clientId=${CLIENT_B}`);
  assert.deepEqual(txIds(byClient), [tid(6), tid(4), tid(3)]);
  assert.equal(byClient.body.totalItems, 3);
  assert.deepEqual(txIds(await call(`${TXN}?clientId=${CLIENT_B.toUpperCase()}`)), [tid(6), tid(4), tid(3)]);
  assert.deepEqual(txIds(await call(`${TXN}?accountId=${ACCOUNT_A1}`)), [tid(5), tid(2), tid(1)]);
});

test('all transactions: from and to use the transaction date and cover whole days', async () => {
  await seedTransactions();
  assert.deepEqual(txIds(await call(`${TXN}?from=2026-10-02&to=2026-10-03`)), [tid(3), tid(2)]);
  assert.deepEqual(txIds(await call(`${TXN}?from=2026-10-04&to=2026-10-04`)), [tid(6), tid(5), tid(4)]);
  assert.deepEqual(txIds(await call(`${TXN}?from=2026-10-04T09:00:00Z`)), [tid(6), tid(5), tid(4)]);
  assert.deepEqual(txIds(await call(`${TXN}?to=2026-10-01T09:00:00Z`)), [tid(1)]);
});

test('all transactions: filters combine', async () => {
  await seedTransactions();
  assert.deepEqual(txIds(await call(`${TXN}?clientId=${CLIENT_A}&status=Completed&transactionType=Deposit`)), [tid(5), tid(1)]);
  assert.deepEqual(txIds(await call(`${TXN}?clientId=${CLIENT_B}&from=2026-10-04&pageSize=1&page=2`)), [tid(4)]);
  assert.deepEqual((await call(`${TXN}?clientId=${CLIENT_A}&status=Pending`)).body.items, []);
});

test('all transactions: bad input is 400, an Agent is 403, and injection changes nothing', async () => {
  await seedTransactions();
  for (const attempt of [
    `${TXN}?status=Done`,
    `${TXN}?clientId=not-a-uuid`,
    `${TXN}?accountId=${encodeURIComponent("x'; DROP TABLE transaction; --")}`,
    `${TXN}?status=${encodeURIComponent("Failed' OR '1'='1")}`,
    `${TXN}?from=2026-02-30`,
    `${TXN}?pageSize=101`,
  ]) {
    assert.equal((await call(attempt)).status, 400, attempt);
  }
  assert.equal((await call(TXN, 'agent')).status, 403);
  const { rows } = await shared.query('SELECT count(*)::integer AS count FROM transaction');
  assert.equal(rows[0].count, 6);
});

test('all transactions: each successful read is audited, and a refused one is not', async () => {
  await seedTransactions();
  const before = (await auditRows()).length;
  await call(`${TXN}?status=Failed`);
  await call(`${TXN}?status=Done`); // 400
  await call(TXN, 'agent'); // 403
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [{ crud_action: 'Read', entity_id: 'transactions:list', agent_id: payloads.admin.sub }]);
});

test('transactions saved by the ingestion Lambda code appear in the API with the same values', async () => {
  await seedTransactions();
  const records = [
    { transactionId: tid(101), clientId: CLIENT_A, accountId: ACCOUNT_A1, transactionType: 'Deposit',
      amount: '250.00', date: '2026-12-01T08:30:00.000Z', status: 'Completed', rowNumber: 1 },
    { transactionId: tid(102), clientId: CLIENT_B, accountId: ACCOUNT_B1, transactionType: 'Withdrawal',
      amount: '19.99', date: '2026-12-01T17:45:10.000Z', status: 'Pending', rowNumber: 2 },
  ];
  const saved = await saveIngestionBatch({
    summary: buildBatchSummary({ accepted: records, rejected: [] }),
    records,
    sourceFile: 'raw/transactions/2026/12/01/transactions_20261201.csv',
    checksum: 'f'.repeat(64),
    triggeredBy: 'EventDriven',
    requestedBy: null,
    startTime: new Date('2026-12-01T18:00:00Z'),
    endTime: new Date('2026-12-01T18:00:05Z'),
  });

  const res = await call(`${TXN}?from=2026-12-01&to=2026-12-01`);
  assert.deepEqual(res.body.items.map((i) => [i.transactionId, i.amount, i.status, i.date, i.batchId]), [
    [tid(102), '19.99', 'Pending', '2026-12-01T17:45:10.000Z', saved.batchId],
    [tid(101), '250.00', 'Completed', '2026-12-01T08:30:00.000Z', saved.batchId],
  ]);
});

// ---------------------------------------------------------------------------------------------
// One transaction: GET /api/transactions/{transactionId}
// ---------------------------------------------------------------------------------------------

const ONE = '/api/transactions';

test('transaction detail: the batch is joined, so source file and ingestion time are present', async () => {
  await seedTransactions();
  const res = await call(`${ONE}/${tid(1)}`, 'agent');
  assert.equal(res.status, 200);
  const batch = (await shared.query('SELECT source_file, created_at FROM ingestion_batch WHERE batch_id = $1', [id(1)])).rows[0];
  const stored = (await shared.query('SELECT created_at FROM transaction WHERE transaction_id = $1', [tid(1)])).rows[0];
  assert.deepEqual(res.body, {
    transactionId: tid(1),
    clientId: CLIENT_A,
    accountId: ACCOUNT_A1,
    transactionType: 'Deposit',
    amount: '0.10',
    date: '2026-10-01T09:00:00.000Z',
    status: 'Completed',
    batchId: id(1),
    sourceFile: batch.source_file,
    ingestedAt: stored.created_at.toISOString(),
  });
  assert.equal(batch.source_file, 'raw/transactions/2026/10/01/transactions_20261001.csv');
});

test('transaction detail: a batch with no source file comes back as sourceFile null, not as an error', async () => {
  await seedTransactions();
  // The schema allows ingestion_batch.source_file to be NULL, so the API must not assume it is set.
  // tid(5) is CLIENT_A's (assigned to the Agent) and points at batch id(3).
  await shared.query('UPDATE ingestion_batch SET source_file = NULL WHERE batch_id = $1', [id(3)]);
  const res = await call(`${ONE}/${tid(5)}`, 'agent');
  assert.equal(res.status, 200);
  assert.equal(res.body.batchId, id(3));
  assert.equal(res.body.sourceFile, null);
});

test('transaction detail: every transaction has a batch, because the column is NOT NULL', async () => {
  await seedTransactions();
  await assert.rejects(
    shared.query(
      `INSERT INTO transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status)
       VALUES ($1, $2, $3, 'Deposit', 1.00, now(), 'Completed')`,
      [tid(900), CLIENT_A, ACCOUNT_A1],
    ),
    (err) => err.code === '23502',
  );
});

test('transaction detail: access follows the assignment, and Admins are refused', async () => {
  await seedTransactions();
  assert.equal((await call(`${ONE}/${tid(1)}`, 'agent')).status, 200); // CLIENT_A, assigned
  assert.equal((await call(`${ONE}/${tid(3)}`, 'agent')).status, 403); // CLIENT_B, someone else's
  assert.equal((await call(`${ONE}/${tid(1)}`, 'admin')).status, 403); // Admins have no per-client access
});

test('transaction detail: unknown is 404 and malformed is 400', async () => {
  assert.equal((await call(`${ONE}/${tid(999)}`, 'agent')).status, 404);
  assert.equal((await call(`${ONE}/nope`, 'agent')).status, 400);
});

test('transaction detail: a view is audited with the Agent, and a refusal is not', async () => {
  await seedTransactions();
  const before = (await auditRows()).length;
  await call(`${ONE}/${tid(2)}`, 'agent'); // 200
  await call(`${ONE}/${tid(3)}`, 'agent'); // 403
  await call(`${ONE}/${tid(999)}`, 'agent'); // 404
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [{ crud_action: 'Read', entity_id: tid(2), agent_id: payloads.agent.sub }]);
});

// ---------------------------------------------------------------------------------------------
// One client's transactions: GET /api/clients/{clientId}/transactions
// ---------------------------------------------------------------------------------------------

const clientTxns = (clientId) => `/api/clients/${clientId}/transactions`;
// The Lambda-saved rows of the earlier test are dated December, so the seeded ones are the October ones.
const SEEDED = 'to=2026-10-31';

test('client transactions: only that client, newest first, with a matching total', async () => {
  await seedTransactions();
  const a = await call(`${clientTxns(CLIENT_A)}?${SEEDED}`, 'agent');
  assert.equal(a.status, 200);
  assert.deepEqual(txIds(a), [tid(5), tid(2), tid(1)]);
  assert.equal(a.body.totalItems, 3);
  assert.ok(a.body.items.every((item) => item.clientId === CLIENT_A));
  assert.equal(a.body.items[1].amount, '1234567890123.45');
});

test('client transactions: paging, filters and an upper-case client id', async () => {
  await seedTransactions();
  const page = await call(`${clientTxns(CLIENT_A.toUpperCase())}?pageSize=1&page=2&${SEEDED}`, 'agent');
  assert.deepEqual(txIds(page), [tid(2)]);
  assert.equal(page.body.totalItems, 3);
  assert.deepEqual(txIds(await call(`${clientTxns(CLIENT_A)}?transactionType=Withdrawal&${SEEDED}`, 'agent')), [tid(2)]);
  assert.deepEqual(txIds(await call(`${clientTxns(CLIENT_A)}?accountId=${ACCOUNT_A1}&from=2026-10-04&${SEEDED}`, 'agent')), [tid(5)]);
  assert.deepEqual((await call(`${clientTxns(CLIENT_A)}?status=Pending`, 'agent')).body.items, []);
});

test('client transactions: the path client cannot be overridden from the query string', async () => {
  await seedTransactions();
  assert.equal((await call(`${clientTxns(CLIENT_A)}?clientId=${CLIENT_B}`, 'agent')).status, 400);
});

test('client transactions: another Agent\'s client is 403, an Admin is 403, a bad id is 400', async () => {
  await seedTransactions();
  assert.equal((await call(clientTxns(CLIENT_B), 'agent')).status, 403);
  assert.equal((await call(clientTxns(CLIENT_A), 'admin')).status, 403);
  assert.equal((await call(clientTxns('nope'), 'agent')).status, 400);
});

test('client transactions: a service token reads any client, and is audited under its client id', async () => {
  await seedTransactions();
  const before = (await auditRows()).length;
  const b = await call(`${clientTxns(CLIENT_B)}?${SEEDED}`, 'service');
  assert.equal(b.status, 200);
  assert.deepEqual(txIds(b), [tid(6), tid(4), tid(3)]);
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [{ crud_action: 'Read', entity_id: CLIENT_B, agent_id: 'internal' }]);
});

test('client transactions: a service token is still refused on the other transaction routes', async () => {
  await seedTransactions();
  assert.equal((await call(`${ONE}/${tid(1)}`, 'service')).status, 403);
  assert.equal((await call(TXN, 'service')).status, 403);
  assert.equal((await call(LIST, 'service')).status, 403);
});

test('client transactions: a view is audited with the Agent, and a refusal is not', async () => {
  await seedTransactions();
  const before = (await auditRows()).length;
  await call(clientTxns(CLIENT_A), 'agent'); // 200
  await call(clientTxns(CLIENT_B), 'agent'); // 403
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [{ crud_action: 'Read', entity_id: CLIENT_A, agent_id: payloads.agent.sub }]);
});

// ---------------------------------------------------------------------------------------------
// One account's transactions: GET /api/accounts/{accountId}/transactions
// ---------------------------------------------------------------------------------------------

const acctTxns = (accountId) => `/api/accounts/${accountId}/transactions`;

test('account transactions: only that account, newest first, with a matching total', async () => {
  await seedTransactions();
  const res = await call(`${acctTxns(ACCOUNT_A1)}?${SEEDED}`, 'agent');
  assert.equal(res.status, 200);
  assert.deepEqual(txIds(res), [tid(5), tid(2), tid(1)]);
  assert.equal(res.body.totalItems, 3);
  assert.ok(res.body.items.every((item) => item.accountId === ACCOUNT_A1));
});

test('account transactions: paging and filters, with an upper-case account id', async () => {
  await seedTransactions();
  const page = await call(`${acctTxns(ACCOUNT_A1.toUpperCase())}?pageSize=1&page=2&${SEEDED}`, 'agent');
  assert.deepEqual(txIds(page), [tid(2)]);
  assert.equal(page.body.totalItems, 3);
  assert.deepEqual(txIds(await call(`${acctTxns(ACCOUNT_A1)}?transactionType=Withdrawal&${SEEDED}`, 'agent')), [tid(2)]);
  assert.deepEqual(txIds(await call(`${acctTxns(ACCOUNT_A1)}?from=2026-10-04&${SEEDED}`, 'agent')), [tid(5)]);
});

test('account transactions: another Agent\'s account, an Admin and a service token are 403', async () => {
  await seedTransactions();
  assert.equal((await call(acctTxns(ACCOUNT_B1), 'agent')).status, 403);
  assert.equal((await call(acctTxns(ACCOUNT_A1), 'admin')).status, 403);
  assert.equal((await call(acctTxns(ACCOUNT_A1), 'service')).status, 403);
});

test('account transactions: an unknown account is an empty list, and a bad id or filter is 400', async () => {
  await seedTransactions();
  const none = await call(acctTxns('99999999-9999-4999-8999-999999999999'), 'agent');
  assert.equal(none.status, 200);
  assert.deepEqual(none.body, { items: [], page: 1, pageSize: 20, totalItems: 0 });
  assert.equal((await call(acctTxns('nope'), 'agent')).status, 400);
  assert.equal((await call(`${acctTxns(ACCOUNT_A1)}?clientId=${CLIENT_A}`, 'agent')).status, 400);
});

test('account transactions: a view is audited with the Agent, and refusals and empty reads are not', async () => {
  await seedTransactions();
  const before = (await auditRows()).length;
  await call(acctTxns(ACCOUNT_A1), 'agent'); // 200
  await call(acctTxns(ACCOUNT_B1), 'agent'); // 403
  await call(acctTxns('99999999-9999-4999-8999-999999999999'), 'agent'); // empty
  const added = (await auditRows()).slice(before);
  assert.deepEqual(added, [{ crud_action: 'Read', entity_id: ACCOUNT_A1, agent_id: payloads.agent.sub }]);
});

// ---------------------------------------------------------------------------------------------
// The audit trail: GET /api/admin/transactions/audit
// ---------------------------------------------------------------------------------------------

const AUDIT = '/api/admin/transactions/audit';

test('audit trail: cursor paging visits every earlier entry once, newest first, with no gaps or repeats', async () => {
  await seedTransactions();
  await call(`${ONE}/${tid(1)}`, 'agent'); // make sure there are several entries
  const { rows } = await shared.query('SELECT log_id FROM audit_log');
  const expected = new Set(rows.map((r) => r.log_id));
  assert.ok(expected.size >= 5);

  const seen = [];
  let url = `${AUDIT}?pageSize=2`;
  for (let guard = 0; guard < 100; guard += 1) {
    const res = await call(url);
    assert.equal(res.status, 200);
    seen.push(...res.body.items.map((i) => i.logId));
    if (!res.body.nextCursor) break;
    url = `${AUDIT}?pageSize=2&cursor=${res.body.nextCursor}`;
  }
  // The entries written by reading the trail itself are newer than the first page, so they are not part of it.
  assert.deepEqual(new Set(seen), expected);
  assert.equal(seen.length, expected.size);
});

test('audit trail: an entry has the agreed fields, and timestamps are ISO UTC with microseconds', async () => {
  const res = await call(`${AUDIT}?action=Read&targetId=${tid(1)}&pageSize=1`);
  assert.equal(res.status, 200);
  const item = res.body.items[0];
  assert.deepEqual(Object.keys(item).sort(), ['action', 'actorId', 'afterValue', 'attributeName', 'beforeValue', 'logId', 'targetId', 'timestamp']);
  assert.equal(item.action, 'Read');
  assert.equal(item.targetId, tid(1));
  assert.equal(item.actorId, payloads.agent.sub);
  assert.match(item.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
});

test('audit trail: filters narrow the result, and a date range excludes entries outside it', async () => {
  const byAction = await call(`${AUDIT}?action=Create&pageSize=100`);
  assert.ok(byAction.body.items.length > 0);
  assert.ok(byAction.body.items.every((i) => i.action === 'Create'));
  const byActor = await call(`${AUDIT}?actorId=${payloads.agent.sub}&pageSize=100`);
  assert.ok(byActor.body.items.length > 0);
  assert.ok(byActor.body.items.every((i) => i.actorId === payloads.agent.sub));
  assert.deepEqual((await call(`${AUDIT}?from=2001-01-01&to=2001-01-02`)).body.items, []);
});

test('audit trail: Agents and service tokens are refused, and bad input or a forged cursor is 400', async () => {
  assert.equal((await call(AUDIT, 'agent')).status, 403);
  assert.equal((await call(AUDIT, 'service')).status, 403);
  assert.equal((await call(`${AUDIT}?action=Drop`)).status, 400);
  assert.equal((await call(`${AUDIT}?cursor=nope`)).status, 400);
  const forged = Buffer.from(JSON.stringify({ at: '2026-10-04T08:30:01.123456Z', id: "1' OR '1'='1" })).toString('base64url');
  assert.equal((await call(`${AUDIT}?cursor=${forged}`)).status, 400);
});

test('audit trail: SQL injection through a filter returns nothing and changes nothing', async () => {
  const before = (await shared.query('SELECT count(*)::integer AS n FROM audit_log WHERE crud_action <> $1', ['Read'])).rows[0].n;
  const res = await call(`${AUDIT}?targetId=${encodeURIComponent("x'; DELETE FROM audit_log; --")}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
  const after = (await shared.query('SELECT count(*)::integer AS n FROM audit_log WHERE crud_action <> $1', ['Read'])).rows[0].n;
  assert.equal(after, before);
});

test('audit trail: reading it is itself audited, and a refused read is not', async () => {
  const before = (await auditRows()).length;
  const ok = await call(`${AUDIT}?pageSize=3`);
  await call(AUDIT, 'agent'); // 403
  await call(`${AUDIT}?action=Drop`); // 400
  const newest = (await shared.query(
    `SELECT crud_action, entity_id, agent_id, after_value FROM audit_log WHERE entity_id = 'audit:list' ORDER BY date_time DESC, log_id DESC LIMIT 1`,
  )).rows[0];
  assert.equal(newest.crud_action, 'Read');
  assert.equal(newest.agent_id, payloads.admin.sub);
  assert.deepEqual(JSON.parse(newest.after_value), { event: 'AUDIT_VIEWED', recordsReturned: ok.body.items.length });
  assert.equal((await auditRows()).length, before + 1);
});

test('audit trail: from is inclusive and to is exclusive, so an entry on the boundary is in exactly one range', async () => {
  await shared.query(
    `INSERT INTO audit_log (crud_action, entity_id, agent_id, date_time)
     VALUES ('Read', 'boundary-test', 'test:boundary', '2030-01-01T00:00:00Z')`,
  );
  const ids = async (query) => (await call(`${AUDIT}?targetId=boundary-test&${query}`)).body.items.length;
  assert.equal(await ids('from=2029-12-31T00:00:00Z&to=2030-01-01T00:00:00Z'), 0); // to is exclusive
  assert.equal(await ids('from=2030-01-01T00:00:00Z&to=2030-01-02T00:00:00Z'), 1); // from is inclusive
  assert.equal(await ids('from=2029-12-31&to=2030-01-01'), 0); // a date alone is the start of that day
});
