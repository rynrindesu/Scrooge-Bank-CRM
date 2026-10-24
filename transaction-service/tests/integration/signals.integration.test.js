'use strict';
/**
 * Integration test of POST /api/transactions/signals (Feature 4) against a REAL PostgreSQL, with the
 * real migrations, through the real app. Uses the same throwaway container helper as the ingestion
 * batch test (a random port on 127.0.0.1, never 5432, removed afterwards). Nothing calls AWS.
 *
 * Checks what the unit tests can only fake: that the aggregate SQL runs, that the windows, the
 * Completed-only net flow, the failed count and the last transaction date are right, that an account
 * paired with the wrong client adds nothing, and that the read leaves one audit entry.
 *
 * THE audit_log TABLE BELOW IS A TEST-ONLY STAND-IN for the database team's table.
 *
 * Needs Docker running.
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

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = '11111111-1111-4111-8111-111111111111';
const C1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const C2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const C3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const A1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const A2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const A3 = 'bbbbbbbb-0000-4000-8000-000000000003';
const A_CLOSED = 'bbbbbbbb-0000-4000-8000-000000000009';

let dbServer;
let savedEnv;
let httpServer;
let post;
let n = 0;

async function txn(clientId, accountId, type, amount, daysAgo, status = 'Completed') {
  n += 1;
  await shared.query(
    `INSERT INTO transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [`cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`, clientId, accountId, type, amount,
      new Date(Date.now() - daysAgo * DAY_MS), status, BATCH],
  );
}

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

  await shared.query('CREATE SCHEMA transactions');
  const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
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
  await shared.query(
    `INSERT INTO ingestion_batch (batch_id, start_time, end_time, status, records_processed, records_accepted,
       records_rejected, rejection_details, triggered_by)
     VALUES ($1, now(), now(), 'Successful', 0, 0, 0, '[]', 'Admin')`,
    [BATCH],
  );

  // C1 pools A1 and A2. Recent (last 30 days): +1000.50 and -200.25 Completed, a Pending deposit and
  // a Failed withdrawal that do not move the net flow. Previous (30 to 60 days): +300 Completed.
  // Older than 60 days: ignored by both windows, but it is not the last transaction.
  await txn(C1, A1, 'Deposit', '1000.50', 2);
  await txn(C1, A2, 'Withdrawal', '200.25', 10);
  await txn(C1, A1, 'Deposit', '999.00', 5, 'Pending');
  await txn(C1, A2, 'Withdrawal', '50.00', 1, 'Failed');
  await txn(C1, A1, 'Deposit', '300.00', 45);
  await txn(C1, A1, 'Deposit', '5000.00', 70);
  // An account the caller does not send (closed): never pooled.
  await txn(C1, A_CLOSED, 'Withdrawal', '9999.00', 3);
  // C2 only has old activity.
  await txn(C2, A3, 'Withdrawal', '80.00', 40);

  const payloads = { service: { client_id: 'internal', scope: 'crm/internal' } };
  const verifier = { verify: async (token) => { if (!payloads[token]) throw new Error('bad'); return payloads[token]; } };
  const app = createApp({ db: shared, verifier, checkActive: async () => true });
  httpServer = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  post = async (body) => {
    const res = await fetch(`${base}/api/transactions/signals`, {
      method: 'POST',
      headers: { Authorization: 'Bearer service', 'Content-Type': 'application/json' },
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

test('signals pool a client\'s accounts, with Completed-only net flow and the failed count', async () => {
  const res = await post({ windowDays: 30, clients: [
    { clientId: C1, accountIds: [A1, A2] },
    { clientId: C2, accountIds: [A3] },
    { clientId: C3, accountIds: [A1] }, // A1 is C1's account: paired with C3 it adds nothing
  ] });
  assert.equal(res.status, 200);
  const [c1, c2, c3] = res.body.items;

  assert.equal(c1.clientId, C1);
  assert.equal(c1.recentCount, 4);
  assert.equal(c1.previousCount, 1);
  assert.equal(c1.recentNetFlow, '800.25');
  assert.equal(c1.previousNetFlow, '300.00');
  assert.equal(c1.recentFailedCount, 1);
  assert.ok(Date.now() - Date.parse(c1.lastTransactionDate) < 1.5 * DAY_MS, 'the Failed withdrawal a day ago is the last one');
  assert.match(c1.lastTransactionDate, /Z$/);

  assert.deepEqual({ ...c2, lastTransactionDate: typeof c2.lastTransactionDate }, {
    clientId: C2, lastTransactionDate: 'string', recentCount: 0, previousCount: 1,
    recentNetFlow: '0.00', previousNetFlow: '-80.00', recentFailedCount: 0,
  });
  assert.deepEqual(c3, {
    clientId: C3, lastTransactionDate: null, recentCount: 0, previousCount: 0,
    recentNetFlow: '0.00', previousNetFlow: '0.00', recentFailedCount: 0,
  });
});

test('the read leaves one audit entry under the service', async () => {
  const before = (await shared.query("SELECT count(*)::int AS n FROM audit_log WHERE entity_id = 'transactions:signals'")).rows[0].n;
  assert.equal((await post({ windowDays: 7, clients: [{ clientId: C1, accountIds: [A1] }] })).status, 200);
  const { rows } = await shared.query(
    "SELECT crud_action, agent_id FROM audit_log WHERE entity_id = 'transactions:signals' ORDER BY date_time DESC");
  assert.equal(rows.length, before + 1);
  assert.deepEqual(rows[0], { crud_action: 'Read', agent_id: 'internal' });
});
