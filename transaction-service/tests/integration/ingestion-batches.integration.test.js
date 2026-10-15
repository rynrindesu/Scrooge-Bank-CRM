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
 * paging and the filters return the right rows, that jsonb comes back as an array, and that
 * an attempt to inject SQL through a filter is refused.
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
const ENV_NAMES = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_SCHEMA', 'DB_SECRET_ARN', 'DB_SECRET_JSON', 'DB_POOL_MAX', 'DB_SSL'];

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
  });
  delete process.env.DB_SSL;
  resetConfigForTests();

  // The real migrations, in order. (In AWS the schema comes from the database team's setup SQL.)
  await shared.query('CREATE SCHEMA transactions');
  const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(files.length >= 2, 'the migrations are found');
  for (const file of files) await shared.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));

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
  const app = createApp({ db: shared, verifier, checkActive: async () => true });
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
