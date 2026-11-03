'use strict';

// Run explicitly: npm run test:integration:audit --workspace=@crm/shared
// Requires PostgreSQL 16+ binaries on PATH (or set PG_BIN to their directory).
// Starts its own disposable cluster over a private Unix socket, with TCP disabled.
// Alternatively AUDIT_TEST_DOCKER=1 uses a disposable postgres:16 container.
// Existing DB_* settings and development databases are never used.
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
const { listAuditLogs } = require('../audit');
const { getPool, closePool } = require('../db');
const { resetConfigForTests } = require('../config');
const { createReq, createRes, run } = require('./helpers');
const { parseAuditLogQuery } = require('../audit/validation');
const { buildAuditLogQueries } = require('../audit/query');

const execute = promisify(execFile);
const binary = name => process.env.PG_BIN ? path.join(process.env.PG_BIN, name) : name;
const uuid = number => `11111111-1111-4111-8111-${String(number).padStart(12, '0')}`;
const injection = "entity' OR 1=1 --";
const fixtures = [
  [1, 'Create', 'entity-1', null, null, 'original', 'service-client', '2026-10-16T08:00:00Z'],
  [2, 'Update', 'entity-1', 'email', '  before@example.invalid  ', '{ "email": "after@example.invalid" }', 'system:import', '2026-10-16T08:01:00.123456Z'],
  [3, 'Update', 'entity-2', 'email', '', null, 'system:import', '2026-10-16T08:01:00.123456Z'],
  [4, 'Delete', 'entity-1', null, 'deleted', null, 'agent-2', '2026-10-16T08:02:00Z'],
  [5, 'Read', 'entity-2', null, null, null, 'agent-2', '2026-10-16T08:03:00Z'],
  [6, 'Read', 'audit_log', null, null, '{"resource":"audit_log"}', 'prior-admin', '2026-10-16T08:04:00Z'],
  [7, 'Update', injection, 'note', 'line one\nline two', '中文 — unchanged', 'service-client', '2026-10-16T08:05:00Z'],
  [8, 'Read', '', null, null, '', 'service-client', '2026-10-16T08:06:00Z'],
  [9, 'Create', 'entity-3', null, null, 'created', 'service-client', '2026-10-16T16:07:00+08:00'],
];
const visibleIds = [9, 8, 7, 5, 4, 3, 2, 1].map(uuid);
let directory, container, control, pool, handler, started = false, inTransaction = false;

before(async () => {
  let connection;
  if (process.env.AUDIT_TEST_DOCKER === '1') {
    container = `crm-audit-test-${randomUUID()}`;
    await execute('docker', ['run', '--detach', '--rm', '--pull=never', '--name', container,
      '--env', 'POSTGRES_PASSWORD=audit-integration-only', '--publish', '127.0.0.1::5432', 'postgres:16']);
    const { stdout } = await execute('docker', ['port', container, '5432/tcp']);
    connection = { host: '127.0.0.1', port: Number(stdout.trim().split(':').at(-1)),
      database: 'postgres', user: 'postgres', password: 'audit-integration-only' };
    for (let attempt = 0; ; attempt++) {
      control = new Client(connection);
      try { await control.connect(); break; }
      catch (error) {
        await control.end();
        if (attempt >= 100) throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  } else {
    directory = await fs.mkdtemp('/private/tmp/crm-audit-integration-');
    const data = path.join(directory, 'data');
    const socket = path.join(directory, 'socket');
    await fs.mkdir(socket);
    await execute(binary('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    await execute(binary('pg_ctl'), ['-D', data, '-l', path.join(directory, 'postgres.log'),
      '-o', `-k ${socket} -p 55439 -c listen_addresses='' -c fsync=off`, '-w', 'start']);
    started = true;
    connection = { host: socket, port: 55439, database: 'postgres', user: 'postgres' };
    control = new Client(connection);
    await control.connect();
  }
  // Use the actual service migration: entity_id is text, values are text, and
  // the audit table has its production constraints and append-only trigger.
  await control.query('CREATE SCHEMA users; SET search_path=users');
  await control.query(await fs.readFile(path.join(__dirname, '../../user-service/migrations/001_users.sql'), 'utf8'));
  await control.query(`CREATE SCHEMA clients;
    CREATE TABLE clients.audit_log (LIKE users.audit_log INCLUDING ALL);
    INSERT INTO clients.audit_log(crud_action,entity_id,agent_id)
      VALUES ('Create','other-schema-only','service-client');
    CREATE ROLE audit_test_runtime LOGIN PASSWORD 'audit-integration-only';
    GRANT USAGE ON SCHEMA users TO audit_test_runtime;
    GRANT SELECT, INSERT ON users.audit_log TO audit_test_runtime`);
  for (const schema of ['clients', 'transactions', 'scoring', 'interactions', 'documents']) {
    if (schema !== 'clients') await control.query(`CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.audit_log (LIKE users.audit_log INCLUDING ALL)`);
  }

  Object.assign(process.env, {
    DB_HOST: connection.host, DB_PORT: String(connection.port), DB_NAME: 'postgres', DB_SCHEMA: 'users',
    DB_SSL: 'false', DB_POOL_MAX: '1', DB_SECRET_ARN: 'local:AUDIT_TEST_DB_SECRET',
    AUDIT_TEST_DB_SECRET: JSON.stringify({ username: 'audit_test_runtime', password: 'audit-integration-only' }),
  });
  resetConfigForTests();
  pool = await getPool();
  handler = listAuditLogs(); // Exercise the real getPool(), not an injected fake.
}, { timeout: 30000 });

after(async () => {
  try {
    await closePool();
  } finally {
    try {
      if (control) await control.end();
    } finally {
      // Only remove the temporary directory after the server has stopped.
      if (started) await execute(binary('pg_ctl'), ['-D', path.join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
      if (container) await execute('docker', ['rm', '--force', container]);
      if (directory) await fs.rm(directory, { recursive: true, force: true });
    }
  }
});

beforeEach(async () => {
  // A one-connection pool keeps fixture inserts and the real handler in the
  // same rollback-only transaction. No DELETE/TRUNCATE of audit rows is needed.
  await pool.query('BEGIN');
  inTransaction = true;
  for (const [id, ...values] of fixtures) {
    await pool.query(`INSERT INTO audit_log(log_id,crud_action,entity_id,attribute_name,
      before_value,after_value,agent_id,date_time) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [uuid(id), ...values]);
  }
});

afterEach(async () => {
  if (inTransaction) {
    await pool.query('ROLLBACK');
    inTransaction = false;
  }
});

async function read(query = {}) {
  const caller = randomUUID();
  const req = Object.assign(createReq(), { query, user: { userId: caller, role: 'Admin' } });
  const res = createRes();
  const beforeCount = Number((await pool.query('SELECT COUNT(*) FROM audit_log')).rows[0].count);
  const outcome = await run(handler, req, res);
  if (outcome?.err || outcome?.thrown) throw outcome.err || outcome.thrown;
  assert.equal(res.statusCode, 200);
  assert.equal(res.ended, true);
  const audits = (await pool.query('SELECT * FROM audit_log WHERE agent_id=$1', [caller])).rows;
  assert.equal(audits.length, 1, 'each successful call inserts exactly one Read entry');
  const audit = audits[0];
  assert.equal(audit.crud_action, 'Read');
  assert.equal(audit.entity_id, query.entityId ?? 'audit_log');
  assert.equal(audit.attribute_name, null);
  assert.equal(audit.before_value, null);
  assert.equal(Number((await pool.query('SELECT COUNT(*) FROM audit_log')).rows[0].count), beforeCount + 1);
  assert.ok(!res.body.items.some(item => item.logId === audit.log_id), 'the current read is inserted after fetching');
  return { body: res.body, audit };
}

function assertIds(body, numbers) {
  assert.deepEqual(body.items.map(item => item.logId), numbers.map(uuid));
  assert.equal(body.totalItems, numbers.length);
}

test('returns defaults and orders timestamps descending, breaking ties by log_id descending', async () => {
  const { body } = await read();
  assert.deepEqual(body.items.map(item => item.logId), visibleIds);
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 20);
  assert.equal(body.totalItems, 8);
});

for (const [field, value, expected] of [
  ['entityId', 'entity-1', [4, 2, 1]],
  ['agentId', 'system:import', [3, 2]],
  ['agentId', 'service-client', [9, 8, 7, 1]],
  ['crudAction', 'Create', [9, 1]],
  ['crudAction', 'Read', [8, 5]],
  ['crudAction', 'Update', [7, 3, 2]],
  ['crudAction', 'Delete', [4]],
  ['attributeName', 'email', [3, 2]],
  ['from', '2026-10-16T08:06:00Z', [9, 8]],
  ['to', '2026-10-16T08:01:00.123456Z', [3, 2, 1]],
]) {
  test(`filters ${field}=${value} in PostgreSQL`, async () => {
    assertIds((await read({ [field]: value })).body, expected);
  });
}

test('combines all exact-match filters and inclusive timestamp bounds with AND', async () => {
  const { body, audit } = await read({
    entityId: 'entity-1', agentId: 'system:import', crudAction: 'Update', attributeName: 'email',
    from: '2026-10-16T08:01:00.123456Z', to: '2026-10-16T08:01:00.123456+00:00',
    includeAuditReads: 'false', page: '1', pageSize: '1',
  });
  assertIds(body, [2]);
  assert.deepEqual(JSON.parse(audit.after_value), {
    resource: 'audit_log',
    filters: {
      page: 1, pageSize: 1, includeAuditReads: false, includeListReads: true,
      entityId: 'entity-1', agentId: 'system:import', crudAction: 'Update', attributeName: 'email',
      from: '2026-10-16T08:01:00.123456Z', to: '2026-10-16T08:01:00.123456+00:00',
    },
    resultCount: 1,
  });
});

test('compares timestamp bounds at PostgreSQL microsecond precision', async () => {
  const { body } = await read({ from: '2026-10-16T08:01:00.123457Z', to: '2026-10-16T08:02:00Z' });
  assertIds(body, [4]);
});

test('treats SQL-looking entity text as an exact value', async () => {
  assertIds((await read({ entityId: injection })).body, [7]);
});

test('matches empty entity IDs and preserves them in the read audit entry', async () => {
  const { body, audit } = await read({ entityId: '' });
  assertIds(body, [8]);
  assert.equal(audit.entity_id, '');
});

test('keeps totalItems across pages and audits the current page count, including an empty page', async () => {
  const seen = [];
  for (const [page, expected] of [[1, [9, 8, 7]], [2, [5, 4, 3]], [3, [2, 1]], [4, []]]) {
    const { body, audit } = await read({ page: String(page), pageSize: '3' });
    assert.equal(body.page, page);
    assert.equal(body.pageSize, 3);
    assert.equal(body.totalItems, 8);
    assert.deepEqual(body.items.map(item => item.logId), expected.map(uuid));
    seen.push(...body.items.map(item => item.logId));
    assert.deepEqual(JSON.parse(audit.after_value), {
      resource: 'audit_log', filters: { page, pageSize: 3, includeAuditReads: false, includeListReads: true }, resultCount: expected.length,
    });
  }
  assert.deepEqual(seen, visibleIds);
});

test('caps a maximum-sized page at 100 while counting all 105 matching records', async () => {
  await pool.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id)
    SELECT 'Create','bulk-' || i,'bulk-client' FROM generate_series(1,105) AS i`);
  const first = await read({ agentId: 'bulk-client', pageSize: '100' });
  const second = await read({ agentId: 'bulk-client', pageSize: '100', page: '2' });
  assert.equal(first.body.items.length, 100);
  assert.equal(second.body.items.length, 5);
  assert.equal(first.body.totalItems, 105);
  assert.equal(second.body.totalItems, 105);
  assert.equal(new Set([...first.body.items, ...second.body.items].map(item => item.logId)).size, 105);
});

test('formats dates as ISO UTC and preserves text, whitespace, JSON-looking strings and nulls', async () => {
  const { body } = await read();
  for (const item of body.items) {
    const fixture = fixtures.find(row => uuid(row[0]) === item.logId);
    assert.deepEqual(item, {
      logId: uuid(fixture[0]), crudAction: fixture[1], entityId: fixture[2], attributeName: fixture[3],
      beforeValue: fixture[4], afterValue: fixture[5], agentId: fixture[6],
      dateTime: new Date(fixture[7]).toISOString(),
    });
    assert.match(item.dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  }
});

test('audits zero matches using validated defaults, with no returned row data', async () => {
  const { body, audit } = await read({ entityId: 'missing' });
  assertIds(body, []);
  assert.deepEqual(JSON.parse(audit.after_value), {
    resource: 'audit_log',
    filters: { page: 1, pageSize: 20, includeAuditReads: false, includeListReads: true, entityId: 'missing' },
    resultCount: 0,
  });
});

test('hides marker rows by default and includes prior reads only when explicitly requested', async () => {
  const first = await read();
  assert.ok(first.body.items.every(item => item.entityId !== 'audit_log'));
  const second = await read({ includeAuditReads: 'true' });
  assert.equal(second.body.totalItems, 10); // Nine fixtures + the first read.
  assert.equal(second.body.items.length, 10);
  assert.ok(second.body.items.some(item => item.logId === uuid(6)));
  assert.ok(second.body.items.some(item => item.logId === first.audit.log_id));
  assert.ok(!second.body.items.some(item => item.logId === second.audit.log_id));
  assert.equal((await read({ includeAuditReads: 'false' })).body.totalItems, 8);
});

test('applies the marker exclusion literally and leaves entity-specific read entries visible', async () => {
  const first = await read({ entityId: 'entity-1' });
  const second = await read({ entityId: 'entity-1' });
  assert.equal(second.body.totalItems, 4);
  assert.ok(second.body.items.some(item => item.logId === first.audit.log_id));
  const hiddenMarker = await read({ entityId: 'audit_log' });
  assertIds(hiddenMarker.body, []);
  const visibleMarker = await read({ entityId: 'audit_log', includeAuditReads: 'true' });
  assert.equal(visibleMarker.body.totalItems, 2); // Seeded marker + hiddenMarker's read.
});

test('uses the configured service schema and runtime SELECT/INSERT grants only', async () => {
  const settings = (await pool.query('SELECT current_schema() AS schema, current_user AS role')).rows[0];
  assert.deepEqual(settings, { schema: 'users', role: 'audit_test_runtime' });
  const { body } = await read({ includeAuditReads: 'true' });
  assert.equal(body.totalItems, 9);
  assert.ok(body.items.every(item => item.entityId !== 'other-schema-only'));
  assertIds((await read({ entityId: 'other-schema-only' })).body, []);
  assert.equal((await control.query('SELECT COUNT(*) FROM clients.audit_log')).rows[0].count, '1');
  assert.equal((await pool.query("SELECT has_schema_privilege(current_user,'clients','USAGE') AS allowed")).rows[0].allowed, false);
  for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
    const result = await pool.query("SELECT has_table_privilege(current_user,'audit_log',$1) AS allowed", [privilege]);
    assert.equal(result.rows[0].allowed, false);
  }
});

test('leaves every pre-existing audit row unchanged after reads', async () => {
  const snapshot = async () => (await pool.query('SELECT * FROM audit_log WHERE log_id=ANY($1::uuid[]) ORDER BY log_id',
    [fixtures.map(row => uuid(row[0]))])).rows;
  const beforeRows = await snapshot();
  await read();
  await read({ includeAuditReads: 'true' });
  assert.deepEqual(await snapshot(), beforeRows);
});

test('rejects invalid queries without adding database rows', async () => {
  for (const query of [{ pageSize: '101' }, { page: '0' }, { crudAction: 'Drop' },
    { from: 'not-a-date' }, { from: '2026-10-17T00:00:00Z', to: '2026-10-16T00:00:00Z' }]) {
    const res = createRes();
    const outcome = await run(handler, { query, user: { userId: randomUUID(), role: 'Admin' } }, res);
    assert.equal(outcome.err.code, 'VALIDATION_FAILED');
    assert.equal(outcome.err.status, 400);
    assert.equal(res.ended, false);
    assert.equal((await pool.query('SELECT COUNT(*) FROM audit_log')).rows[0].count, '9');
  }
});

test('hides directory reads through the real handler while retaining the saved audit rows', async () => {
  await pool.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id) VALUES
    ('Read','users:list','directory-test'), ('Create','created-admin','directory-test')`);
  const { body } = await read({ includeListReads: 'false', agentId: 'directory-test', pageSize: '1' });
  assert.equal(body.totalItems, 1);
  assert.deepEqual(body.items.map(row => row.entityId), ['created-admin']);
  assert.equal((await pool.query("SELECT count(*) FROM audit_log WHERE agent_id='directory-test'")).rows[0].count, '2');
  const included = await read({ includeListReads: 'true', agentId: 'directory-test' });
  assert.equal(included.body.totalItems, 2);
});

const collections = {
  users: [['users:list', null]],
  clients: [['clients:list', null], ['clients:active-accounts', null],
    ['client-id', '{ "entityType" : "AccountList" }']],
  transactions: [['transactions:list', null], ['ingestion-batches:list', null],
    ['client-id', '{"resource":"client-transactions"}'], ['account-id', '{"resource":"account-transactions"}']],
  scoring: [['churn-scores:list', null]],
  interactions: [['admin-interactions', null], ['client-id', '{"resource":"client_goal"}'],
    ['client-id', '{"resource":"interaction"}'], ['client-id', '{"resource":"task"}']],
  documents: [['onboarding_jobs:list', null]],
};
for (const [schema, listReads] of Object.entries(collections)) {
  test(`${schema}: filters lists before pagination while preserving mutations and uncertain reads`, async () => {
    await control.query('BEGIN');
    try {
      await control.query(`SET LOCAL search_path=${schema}`);
      const keep = [
        ['Create', listReads[0][0], listReads[0][1]],
        ['Update', listReads[0][0], listReads[0][1]],
        ['Delete', listReads[0][0], listReads[0][1]],
        ...[null, '', 'plain text', '{broken', 'false', '[]', 'null', '"text"', '{"x":1e999999}']
          .map(value => ['Read', 'uncertain-record', value]),
        ['Read', 'individual-record', '{"resource":"client-profile"}'],
        ['Read', 'individual-record', '{"resource":"client-transactions-summary"}'],
        ['Read', 'individual-record', '{"resource":"snapshot"}'],
        ['Read', 'individual-record', '{"document":"viewed"}'],
        ['Read', 'cross-service', schema === 'interactions' ? '{"entityType":"AccountList"}' : '{"resource":"task"}'],
        ['Read', 'unknown:list', '{"resource":"unknown"}'],
        ['Read', 'audit_log', '{"resource":"audit_log"}'],
        ['Read', listReads[0][0], '{"resource":"audit_log"}'],
      ];
      const rows = [...listReads.map(([id, value]) => ['Read', id, value]), ...keep];
      const keepIds = [];
      for (const [index, [action, entityId, afterValue]] of rows.entries()) {
        const id = randomUUID();
        if (index >= listReads.length) keepIds.push(id);
        await control.query(`INSERT INTO audit_log(log_id,crud_action,entity_id,attribute_name,after_value,agent_id)
          VALUES($1,$2,$3,$4,$5,'list-filter-test')`, [id, action, entityId, action === 'Update' ? 'status' : null, afterValue]);
      }
      const seen = [];
      for (let page = 1; page <= Math.ceil(keep.length / 3); page++) {
        const queries = buildAuditLogQueries(parseAuditLogQuery({ includeListReads: 'false', includeAuditReads: 'true',
          agentId: 'list-filter-test', page: String(page), pageSize: '3' }));
        const result = await control.query(queries.list.text, queries.list.values);
        assert.equal(Number((await control.query(queries.count.text, queries.count.values)).rows[0].total_items), keep.length);
        seen.push(...result.rows.map(row => row.log_id));
      }
      assert.deepEqual(seen.sort(), keepIds.sort());
      const included = buildAuditLogQueries(parseAuditLogQuery({ includeListReads: 'true', includeAuditReads: 'true', agentId: 'list-filter-test' }));
      assert.equal(Number((await control.query(included.count.text, included.count.values)).rows[0].total_items), rows.length);
      const auditHidden = buildAuditLogQueries(parseAuditLogQuery({ includeListReads: 'false', agentId: 'list-filter-test' }));
      assert.equal(Number((await control.query(auditHidden.count.text, auditHidden.count.values)).rows[0].total_items), keep.length - 1);
    } finally {
      await control.query('ROLLBACK');
    }
  });
}
