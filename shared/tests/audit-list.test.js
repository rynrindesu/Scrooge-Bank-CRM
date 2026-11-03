'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { listAuditLogs } = require('../audit');
const { parseAuditLogQuery } = require('../audit/validation');
const { buildAuditLogQueries } = require('../audit/query');
const { createReq, createRes, run } = require('./helpers');

function request(query = {}) {
  return Object.assign(createReq(), { query, user: { userId: 'admin-1', role: 'Admin' } });
}

function fakePool(rows = [], totalItems = String(rows.length)) {
  const calls = [];
  return {
    calls,
    async query(text, values) {
      calls.push({ text, values });
      if (text.startsWith('SELECT COUNT(*)')) {
        return { rows: [{ total_items: totalItems }] };
      }
      if (text.startsWith('INSERT INTO')) {
        return { rows: [{ log_id: `read-${calls.length}` }] };
      }
      return { rows };
    },
  };
}

function auditInserts(pool) {
  return pool.calls.filter(call => call.text.startsWith('INSERT INTO'));
}

function auditRow(overrides = {}) {
  return {
    log_id: 'log-1',
    crud_action: 'Update',
    entity_id: 'entity-1',
    attribute_name: 'email',
    before_value: '  before@example.com  ',
    after_value: '{"email":"after@example.com"}',
    agent_id: 'system:ingestion',
    date_time: new Date('2026-10-16T08:00:00.000Z'),
    ...overrides,
  };
}

test('exports the same handler through the root and audit package entry points', () => {
  assert.equal(require('@crm/shared').listAuditLogs, listAuditLogs);
  assert.equal(require('@crm/shared/audit').listAuditLogs, listAuditLogs);
});

test('importing the audit module does not load database dependencies', () => {
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const audit = require('./audit');
    assert.equal(typeof audit.writeAudit, 'function');
    assert.equal(typeof audit.auditChanges, 'function');
    assert.equal(typeof audit.listAuditLogs, 'function');
    assert.equal(require.cache[require.resolve('./db')], undefined);
  `], { cwd: require('node:path').resolve(__dirname, '..') });
});

test('creates middleware without acquiring a pool; obtains it when a request runs', async () => {
  const pool = fakePool();
  let acquisitions = 0;
  const handler = listAuditLogs({ getPool: async () => {
    acquisitions += 1;
    return pool;
  } });
  assert.equal(typeof handler, 'function');
  assert.equal(acquisitions, 0);

  await run(handler, request(), createRes());
  assert.equal(acquisitions, 1);
});

test('returns mapped rows, UTC dates, unchanged values, and the full numeric count', async () => {
  const pool = fakePool([auditRow()], '47');
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }),
    request({ page: '2', pageSize: '1' }), res);

  assert.equal(result, undefined);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    items: [{
      logId: 'log-1',
      crudAction: 'Update',
      entityId: 'entity-1',
      attributeName: 'email',
      beforeValue: '  before@example.com  ',
      afterValue: '{"email":"after@example.com"}',
      agentId: 'system:ingestion',
      dateTime: '2026-10-16T08:00:00.000Z',
    }],
    page: 2,
    pageSize: 1,
    totalItems: 47,
  });
  // Use the actual writer: inspect the SQL and serialized payload sent to this pool.
  const inserts = auditInserts(pool);
  assert.equal(inserts.length, 1);
  assert.equal(pool.calls.length, 3);
  assert.deepEqual(inserts[0].values, [
    'Read', 'audit_log', null, null,
    JSON.stringify({
      resource: 'audit_log',
      filters: { page: 2, pageSize: 1, includeAuditReads: false, includeListReads: true },
      resultCount: 1,
    }),
    'admin-1',
  ]);
  // The entire entry above contains metadata only, including none of the row data.
  assert.match(inserts[0].text, /^INSERT INTO .*audit_log .*VALUES \(\$1, \$2, \$3, \$4, \$5, \$6\)/s);
});

test('preserves null values and database ordering while normalizing timestamps', async () => {
  const pool = fakePool([
    auditRow({ log_id: 'log-2', date_time: '2026-10-16T16:00:00+08:00',
      attribute_name: null, before_value: null, after_value: '' }),
    auditRow({ log_id: 'log-1', date_time: new Date('2026-10-16T07:00:00Z') }),
  ]);
  const res = createRes();
  await run(listAuditLogs({ getPool: async () => pool }), request(), res);

  assert.deepEqual(res.body.items.map(row => row.logId), ['log-2', 'log-1']);
  assert.equal(res.body.items[0].dateTime, '2026-10-16T08:00:00.000Z');
  assert.equal(res.body.items[1].dateTime, '2026-10-16T07:00:00.000Z');
  assert.equal(res.body.items[0].attributeName, null);
  assert.equal(res.body.items[0].beforeValue, null);
  assert.equal(res.body.items[0].afterValue, '');
});

test('returns defaults and an empty items array for zero matching records', async () => {
  const pool = fakePool();
  const res = createRes();
  await run(listAuditLogs({ getPool: async () => pool }), request(), res);
  assert.deepEqual(res.body, { items: [], page: 1, pageSize: 20, totalItems: 0 });
  assert.equal(auditInserts(pool).length, 1);
  assert.equal(JSON.parse(auditInserts(pool)[0].values[4]).resultCount, 0);
});

test('retains the matching total when the requested page has no items', async () => {
  const pool = fakePool([], '47');
  const res = createRes();
  await run(listAuditLogs({ getPool: async () => pool }), request({ page: '4' }), res);
  assert.deepEqual(res.body, { items: [], page: 4, pageSize: 20, totalItems: 47 });
  assert.equal(auditInserts(pool).length, 1);
  assert.equal(JSON.parse(auditInserts(pool)[0].values[4]).resultCount, 0);
});

test('executes the query builder output using validated request filters', async () => {
  const query = {
    entityId: 'entity-1', agentId: 'system:ingestion', crudAction: 'Update',
    attributeName: 'email', from: '2026-10-01T00:00:00Z',
    to: '2026-10-20T00:00:00Z', includeAuditReads: 'true', page: '3', pageSize: '10',
  };
  const pool = fakePool();
  const expected = buildAuditLogQueries(parseAuditLogQuery(query));
  await run(listAuditLogs({ getPool: async () => pool }), request(query), createRes());
  assert.deepEqual(pool.calls.slice(0, 2), [expected.list, expected.count]);
  assert.equal(pool.calls.length, 3);
  assert.match(pool.calls[2].text, /^INSERT INTO .*audit_log/);
  const [insert] = auditInserts(pool);
  assert.equal(insert.values[1], query.entityId);
  assert.equal(insert.values[5], 'admin-1'); // Caller, not the agentId being filtered.
  assert.deepEqual(JSON.parse(insert.values[4]), {
    resource: 'audit_log', filters: parseAuditLogQuery(query), resultCount: 0,
  });
  assert.equal(query.page, '3');
  assert.equal(query.includeAuditReads, 'true');
});

test('invalid queries reach next as field-specific validation errors before pool acquisition', async () => {
  let acquisitions = 0;
  const handler = listAuditLogs({ getPool: async () => { acquisitions += 1; } });
  const res = createRes();
  const result = await run(handler, request({ pageSize: '101' }), res);

  assert.equal(result.nextCalled, true);
  assert.equal(result.err.code, 'VALIDATION_FAILED');
  assert.equal(result.err.status, 400);
  assert.equal(result.err.details[0].field, 'pageSize');
  assert.equal(acquisitions, 0);
  assert.equal(res.ended, false);
});

test('pool acquisition failures reach next without sending a success response', async () => {
  const error = new Error('Pool unavailable');
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => { throw error; } }),
    request(), res);
  assert.equal(result.err, error);
  assert.equal(res.ended, false);
});

test('list query failures reach next and do not run the count query or respond', async () => {
  const error = new Error('List query failed');
  const pool = fakePool();
  pool.query = async (text, values) => {
    pool.calls.push({ text, values });
    throw error;
  };
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }), request(), res);
  assert.equal(result.err, error);
  assert.equal(pool.calls.length, 1);
  assert.equal(res.ended, false);
});

test('count query failures reach next without returning a partial response', async () => {
  const error = new Error('Count query failed');
  const pool = fakePool([auditRow()]);
  const query = pool.query.bind(pool);
  pool.query = async (text, values) => {
    if (text.startsWith('SELECT COUNT(*)')) {
      pool.calls.push({ text, values });
      throw error;
    }
    return query(text, values);
  };
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }), request(), res);
  assert.equal(result.err, error);
  assert.equal(pool.calls.length, 2);
  assert.equal(auditInserts(pool).length, 0);
  assert.equal(res.ended, false);
});

test('preserves an explicitly supplied empty entityId in the Read audit entry', async () => {
  const pool = fakePool();
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }),
    request({ entityId: '' }), res);

  assert.equal(result, undefined);
  assert.equal(res.statusCode, 200);
  const inserts = auditInserts(pool);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].values[1], '');
  assert.equal(JSON.parse(inserts[0].values[4]).filters.entityId, '');
});

test('writes exactly one audit entry for each successful request', async () => {
  const pool = fakePool([auditRow()]);
  const handler = listAuditLogs({ getPool: async () => pool });

  for (let invocation = 1; invocation <= 2; invocation += 1) {
    const res = createRes();
    await run(handler, request(), res);
    assert.equal(res.ended, true);
    assert.equal(auditInserts(pool).length, invocation);
    assert.equal(pool.calls.length, invocation * 3);
  }
});

test('fetches list and count before the audit insert, and waits for it before responding', async () => {
  const events = [];
  let finishInsert;
  let insertStarted;
  const waitingForInsert = new Promise(resolve => { finishInsert = resolve; });
  const started = new Promise(resolve => { insertStarted = resolve; });
  const pool = fakePool([auditRow()], '47');
  const query = pool.query.bind(pool);
  pool.query = async (text, values) => {
    if (text.startsWith('INSERT INTO')) {
      events.push('insert-start');
      insertStarted();
      await waitingForInsert;
      const result = await query(text, values);
      events.push('insert-complete');
      return result;
    }
    events.push(text.startsWith('SELECT COUNT(*)') ? 'count' : 'list');
    return query(text, values);
  };
  const res = createRes();
  res.once('finish', () => events.push('response'));
  const response = run(listAuditLogs({ getPool: async () => pool }),
    request({ includeAuditReads: 'true' }), res);

  await started;
  try {
    assert.deepEqual(events, ['list', 'count', 'insert-start']);
    assert.equal(res.ended, false);
  } finally {
    finishInsert();
  }
  assert.equal(await response, undefined);
  assert.deepEqual(events, ['list', 'count', 'insert-start', 'insert-complete', 'response']);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.totalItems, 47); // Neither result includes this request's INSERT.
  assert.equal(auditInserts(pool).length, 1);
});

test('audit insert failures reach next without responding or retrying the write', async () => {
  const error = new Error('Audit insert failed');
  const pool = fakePool([auditRow()]);
  const query = pool.query.bind(pool);
  pool.query = async (text, values) => {
    if (text.startsWith('INSERT INTO')) {
      pool.calls.push({ text, values });
      throw error;
    }
    return query(text, values);
  };
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }), request(), res);

  assert.equal(result.err, error);
  assert.equal(pool.calls.length, 3);
  assert.equal(auditInserts(pool).length, 1);
  assert.equal(res.ended, false);
  assert.equal(res.body, undefined);
});

test('response mapping failures do not write a successful Read audit entry', async () => {
  const pool = fakePool([auditRow({ date_time: 'invalid-date' })]);
  const res = createRes();
  const result = await run(listAuditLogs({ getPool: async () => pool }), request(), res);

  assert.ok(result.err instanceof RangeError);
  assert.equal(pool.calls.length, 2);
  assert.equal(auditInserts(pool).length, 0);
  assert.equal(res.ended, false);
});
