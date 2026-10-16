'use strict';
/**
 * Tests the audit trail handler (src/routes/audit.js) against a fake database that records the SQL
 * it is given. Checks:
 *   - the response shape, newest first, with a cursor only when there is another page
 *   - every filter and the cursor reach the database as parameters, never inside the SQL text
 *   - the cursor round-trips, and a forged or malformed cursor is refused
 *   - bad input is refused before any query runs
 *   - reading the trail writes its own Read entry in the same transaction, and a failed write
 *     means nothing is returned
 * No real database or web server is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuditRoutes, decodeCursor, encodeCursor } = require('../src/routes/audit');

const ADMIN = '22222222-2222-4222-8222-222222222222';
const logId = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const entry = (n, extra = {}) => ({
  log_id: logId(n),
  crud_action: 'Read',
  entity_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  agent_id: '33333333-3333-4333-8333-333333333333',
  attribute_name: null,
  before_value: null,
  after_value: null,
  timestamp: `2026-10-04T08:30:0${n}.123456Z`,
  ...extra,
});

function fakeDb({ rows = [entry(1)] } = {}) {
  const calls = [];
  const audits = [];
  return {
    calls,
    audits,
    withTransaction: async (fn) => fn({ query: async (sql, params) => (calls.push({ sql, params }), { rows }) }),
    writeAudit: async (tx, e) => {
      assert.equal(typeof tx.query, 'function', 'the audit entry is written with the transaction');
      audits.push(e);
    },
  };
}

async function run(db, query = {}) {
  const res = { body: undefined, json(b) { this.body = b; return this; } };
  await createAuditRoutes({ db }).list({ query, user: { userId: ADMIN } }, res);
  return res.body;
}

test('an entry has only the documented fields, and there is no cursor on the last page', async () => {
  const body = await run(fakeDb({ rows: [entry(1, { attribute_name: 'status', before_value: 'Pending', after_value: 'Completed', crud_action: 'Update' })] }));
  assert.deepEqual(body, {
    items: [{
      logId: logId(1),
      action: 'Update',
      timestamp: '2026-10-04T08:30:01.123456Z',
      actorId: '33333333-3333-4333-8333-333333333333',
      targetId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      attributeName: 'status',
      beforeValue: 'Pending',
      afterValue: 'Completed',
    }],
    pageSize: 25,
    nextCursor: null,
  });
});

test('newest first with the log id as tie-break, fetching one extra row to know if there is a next page', async () => {
  const db = fakeDb();
  await run(db, { pageSize: '10' });
  assert.match(db.calls[0].sql, /ORDER BY date_time DESC, log_id DESC/);
  assert.deepEqual(db.calls[0].params, [11]);
});

test('when there is another page the cursor points at the last visible row and round-trips', async () => {
  const db = fakeDb({ rows: [entry(3), entry(2), entry(1)] });
  const body = await run(db, { pageSize: '2' });
  assert.equal(body.items.length, 2);
  assert.deepEqual(decodeCursor(body.nextCursor), { at: '2026-10-04T08:30:02.123456Z', id: logId(2) });

  const next = fakeDb();
  await run(next, { pageSize: '2', cursor: body.nextCursor });
  assert.match(next.calls[0].sql, /\(date_time, log_id\) < \(\$1::timestamptz, \$2::uuid\)/);
  assert.deepEqual(next.calls[0].params, ['2026-10-04T08:30:02.123456Z', logId(2), 3]);
});

test('every filter is a parameter, in a fixed order, and never part of the SQL text', async () => {
  const db = fakeDb();
  await run(db, {
    action: 'Update', actorId: 'system:ingestion', targetId: "x' OR '1'='1", from: '2026-10-01', to: '2026-10-04',
  });
  const { sql, params } = db.calls[0];
  assert.match(sql, /WHERE crud_action = \$1 AND agent_id = \$2 AND entity_id = \$3 AND date_time >= \$4 AND date_time < \$5/);
  assert.deepEqual(params.slice(0, 3), ['Update', 'system:ingestion', "x' OR '1'='1"]);
  assert.equal(params[3].toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(params[4].toISOString(), '2026-10-04T00:00:00.000Z');
  assert.ok(!/Update|system:ingestion|OR '1'/.test(sql));
});

test('bad input is refused before the database is touched, and nothing is audited', async () => {
  const bad = [
    { action: 'Read ' }, { action: 'Drop' }, { pageSize: '101' }, { pageSize: '0' }, { actorId: '' },
    { targetId: 'x'.repeat(161) }, { from: '2026-02-30' }, { from: '2026-10-05', to: '2026-10-04' }, { from: '2026-10-04', to: '2026-10-04' },
    { cursor: 'not a cursor' }, { cursor: Buffer.from('{"at":"2026-10-04","id":"x"}').toString('base64url') },
    { cursor: Buffer.from(JSON.stringify({ at: '2026-10-04T08:30:01.123456Z', id: logId(1), extra: 1 })).toString('base64url') },
    { sort: 'asc' }, { page: '2' }, { action: ['Read', 'Update'] },
  ];
  for (const query of bad) {
    const db = fakeDb();
    await assert.rejects(run(db, query), { code: 'VALIDATION_FAILED' }, JSON.stringify(query));
    assert.equal(db.calls.length, 0);
    assert.deepEqual(db.audits, []);
  }
});

test('a cursor this service issued is accepted, and a hand-built one with a bad id or time is not', () => {
  assert.ok(decodeCursor(encodeCursor({ timestamp: '2026-10-04T08:30:01.123456Z', log_id: logId(1) })));
  const forge = (c) => Buffer.from(JSON.stringify(c)).toString('base64url');
  assert.equal(decodeCursor(forge({ at: '2026-10-04T08:30:01Z', id: logId(1) })), null);
  assert.equal(decodeCursor(forge({ at: '2026-10-04T08:30:01.123456Z', id: "1' OR '1'='1" })), null);
  assert.equal(decodeCursor(forge(['at', 'id'])), null);
});

test('reading the trail writes one Read entry for the Admin, recording how many rows were returned', async () => {
  const db = fakeDb({ rows: [entry(2), entry(1)] });
  await run(db);
  assert.deepEqual(db.audits, [{
    crudAction: 'Read',
    entityId: 'audit:list',
    agentId: ADMIN,
    afterValue: { event: 'AUDIT_VIEWED', recordsReturned: 2 },
  }]);
});

test('the entry counts only the rows returned, not the extra row used to detect a next page', async () => {
  const db = fakeDb({ rows: [entry(3), entry(2), entry(1)] });
  await run(db, { pageSize: '2' });
  assert.equal(db.audits[0].afterValue.recordsReturned, 2);
});

test('if the audit entry cannot be written the read fails and nothing is returned', async () => {
  const db = fakeDb();
  db.writeAudit = async () => { throw new Error('audit_log is not writable'); };
  await assert.rejects(run(db), /audit_log is not writable/);
});

test('from is inclusive and to is exclusive, with a full timestamp or a date alone', async () => {
  const db = fakeDb();
  await run(db, { from: '2026-10-04T00:00:00.000Z', to: '2026-10-05T00:00:00.000Z' });
  const { sql, params } = db.calls[0];
  assert.match(sql, /date_time >= \$1 AND date_time < \$2/);
  assert.equal(params[0].toISOString(), '2026-10-04T00:00:00.000Z');
  assert.equal(params[1].toISOString(), '2026-10-05T00:00:00.000Z');
});
