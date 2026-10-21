'use strict';
// Explicit opt-in. Use a newly initialized /tmp/crm-reconciliation-* PostgreSQL
// cluster with a sibling socket directory; never point this at CRM/Aurora.
// RUN_ISOLATED_RECONCILIATION_TESTS=true TEST_PG_SOCKET=/tmp/crm-reconciliation-.../socket \
//   TEST_PG_PORT=55437 node user-service/tests/reconciliation.integration.js
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client, Pool } = require('pg');
const { createJobs } = require('../src/jobs');
const { createWorker } = require('../src/worker');
const { createMaintenanceQueue } = require('../src/maintenance-queue');

const uuid = number => `11111111-1111-4111-8111-${String(number).padStart(12, '0')}`;
const logger = { warn() {} };

function transport() {
  let nextId = 0;
  const messages = [], published = [];
  let deliveries = 0;
  function enqueue(body, sentAt) {
    messages.push({ Body: JSON.stringify(body), ReceiptHandle: `receipt-${++nextId}`,
      Attributes: { SentTimestamp: String(sentAt) }, inFlight: false });
  }
  const client = { send: async command => {
    switch (command.constructor.name) {
      case 'ReceiveMessageCommand': {
        const message = messages.find(item => !item.inFlight);
        if (!message) return {};
        message.inFlight = true;
        deliveries++;
        return { Messages: [message] };
      }
      case 'SendMessageCommand': {
        const body = JSON.parse(command.input.MessageBody);
        published.push(body);
        enqueue(body, Date.now());
        return {};
      }
      case 'DeleteMessageCommand': {
        const index = messages.findIndex(item => item.ReceiptHandle === command.input.ReceiptHandle);
        assert.notEqual(index, -1, 'only a received message may be acknowledged');
        messages.splice(index, 1);
        return {};
      }
      case 'ChangeMessageVisibilityCommand': return {};
      default: assert.fail(`Unexpected SQS command: ${command.constructor.name}`);
    }
  } };
  return { client, enqueue, published, messages, deliveries: () => deliveries };
}

function fixture(db) {
  const sqs = transport();
  const jobs = createJobs(db, {
    provision: async () => assert.fail('these fixtures must not call Cognito'),
    disable: async () => assert.fail('these fixtures must not call Cognito'),
    signOut: async () => assert.fail('missing-user fixtures must fail before Cognito')
  });
  const maintenanceQueue = createMaintenanceQueue(db,
    { region: 'ap-southeast-1', maintenanceQueueUrl: 'isolated-test-only' }, { client: sqs.client });
  const worker = createWorker({ db, jobs, maintenanceQueue, cloudtrailEnabled: false,
    identityQueue: { drain: async () => {} }, recoveryAudit: async () => {}, auditQueue: async () => {},
    importer: async () => assert.fail('CloudTrail is disabled in this fixture') });
  async function finish(limit = 8) {
    for (let tick = 0; sqs.messages.length && tick < limit; tick++) await worker.tick();
    assert.equal(sqs.messages.length, 0, 'maintenance must finish without an endless continuation chain');
  }
  return { jobs, worker, sqs, finish };
}

async function seed(db, count, before) {
  await db.query(`INSERT INTO identity_job(job_id,kind,created_at,updated_at)
    SELECT ('11111111-1111-4111-8111-' || lpad(i::text,12,'0'))::uuid, 'SIGN_OUT',
      $2::timestamptz - interval '1 day', $2::timestamptz - interval '1 hour'
    FROM generate_series(1,$1::int) AS i`, [count, before]);
}

async function attempts(db) {
  return (await db.query('SELECT job_id,state,attempts,last_error FROM identity_job ORDER BY job_id')).rows;
}

async function backlogAndRedelivery(db) {
  const before = new Date(Date.now() - 1000).toISOString();
  await seed(db, 1205, before);
  // This job appears after the run's cutoff and must wait for a later run.
  await db.query("INSERT INTO identity_job(job_id,kind) VALUES($1,'SIGN_OUT')", [uuid(1206)]);
  const f = fixture(db);
  const initial = { version: 1, kind: 'maintenance' };
  f.sqs.enqueue(initial, Date.parse(before));
  await f.finish();
  assert.equal(f.sqs.deliveries(), 2, '1,205 eligible jobs require two bounded deliveries');
  const first = await attempts(db);
  assert.equal(first.length, 1206);
  for (const row of first.slice(0, 1205)) {
    assert.equal(row.state, 'Pending');
    assert.equal(row.attempts, 1, `${row.job_id} should get one failed attempt per run`);
    assert.ok(row.last_error, 'the real processJob failure must remain recorded');
  }
  assert.equal(first[1205].attempts, 0, 'a newly created job is outside the frozen run');
  assert.equal(f.sqs.published.length, 1);
  assert.deepEqual(f.sqs.published[0].reconciliation, { before, after: uuid(1000) });

  // Real SQS can redeliver the initial message after the continuation was sent,
  // and can deliver that continuation more than once. Keep the original cutoff.
  f.sqs.enqueue(initial, Date.parse(before));
  f.sqs.enqueue(f.sqs.published[0], Date.now());
  await f.finish();
  assert.deepEqual(await attempts(db), first, 'redelivery must not retry failures from the same run');
  assert.equal(f.sqs.published.length, 1, 'duplicates must not create fresh continuation chains');

  // Simulate elapsed eligibility time in persisted rows. A JS fake clock alone
  // cannot advance PostgreSQL now(); the separate worker tests cover daily timing.
  await db.query("UPDATE identity_job SET updated_at=now()-interval '2 minutes' WHERE attempts>0");
  const later = new Date().toISOString();
  f.sqs.enqueue(initial, Date.parse(later));
  await f.finish();
  const second = await attempts(db);
  for (const row of second.slice(0, 1205)) assert.equal(row.attempts, 2, row.job_id);
  assert.equal(second[1205].attempts, 1, 'the later run includes the previously deferred new job');
  const beforeIdle = await attempts(db);
  for (let tick = 0; tick < 10; tick++) await f.worker.tick();
  assert.deepEqual(await attempts(db), beforeIdle, 'empty queues must leave failed jobs asleep');
  f.worker.stop();
  console.log('PASS real jobs + worker + maintenance queue: 1,205 failures, bounded continuations, duplicate delivery, later retry and deferred new work');
}

async function lockedRow(db, pool) {
  await db.query('DELETE FROM identity_job');
  const before = new Date(Date.now() - 1000).toISOString();
  await seed(db, 11, before);
  const lock = await pool.connect();
  const f = fixture(db);
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT job_id FROM identity_job WHERE job_id=$1 FOR UPDATE', [uuid(1)]);
    f.sqs.enqueue({ version: 1, kind: 'maintenance' }, Date.parse(before));
    await f.finish();
    let rows = await attempts(db);
    assert.equal(rows[0].attempts, 0, 'a locked job must be skipped rather than waited on or retried in a loop');
    for (const row of rows.slice(1)) assert.equal(row.attempts, 1, 'the cursor must advance beyond the locked row');
    await lock.query('COMMIT');

    f.sqs.enqueue({ version: 1, kind: 'maintenance' }, Date.now());
    await f.finish();
    rows = await attempts(db);
    for (const row of rows) assert.equal(row.attempts, 1, 'a later run recovers the unlocked job without immediately retrying the other failures');
    console.log('PASS real PostgreSQL row locks: skipped work cannot stall the run and is recovered by a later run');
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
    f.worker.stop();
  }
}

async function main() {
  if (process.env.RUN_ISOLATED_RECONCILIATION_TESTS !== 'true')
    throw new Error('Explicit opt-in required: RUN_ISOLATED_RECONCILIATION_TESTS=true');
  if (!process.env.TEST_PG_SOCKET) throw new Error('TEST_PG_SOCKET must identify a fresh temporary cluster socket');
  const socket = await fs.realpath(process.env.TEST_PG_SOCKET);
  const clusterRoot = path.dirname(socket);
  if (!/^\/(?:private\/)?tmp\/crm-reconciliation-[^/]+$/.test(clusterRoot))
    throw new Error('Refusing a socket outside a fresh /tmp/crm-reconciliation-* cluster');
  const connection = { host: socket, port: Number(process.env.TEST_PG_PORT || 55437),
    user: 'postgres', database: 'postgres' };
  const control = new Client(connection);
  await control.connect();
  const schema = `reconciliation_test_${process.pid}`;
  let pool, created = false;
  try {
    const data = (await control.query('SHOW data_directory')).rows[0].data_directory;
    if (path.dirname(await fs.realpath(data)) !== clusterRoot)
      throw new Error('Refusing a PostgreSQL server whose data directory is outside the fresh temporary cluster');
    await control.query(`CREATE SCHEMA ${schema}`);
    created = true;
    pool = new Pool({ ...connection, max: 4, options: `-c search_path=${schema} -c statement_timeout=10000` });
    const db = { query: (...args) => pool.query(...args), logger,
      writeAudit: async () => assert.fail('missing-user fixtures must not write a successful audit entry'),
      withTransaction: async run => {
        const tx = await pool.connect();
        try {
          await tx.query('BEGIN');
          const result = await run(tx);
          await tx.query('COMMIT');
          return result;
        } catch (error) {
          await tx.query('ROLLBACK');
          throw error;
        } finally { tx.release(); }
      } };
    // Reuse the actual schema, constraints and indexes rather than a SQL-shaped mock.
    await db.query(await fs.readFile(path.join(__dirname, '../migrations/001_users.sql'), 'utf8'));
    await backlogAndRedelivery(db);
    await lockedRow(db, pool);
  } finally {
    if (pool) await pool.end();
    if (created) await control.query(`DROP SCHEMA ${schema} CASCADE`);
    await control.end();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
