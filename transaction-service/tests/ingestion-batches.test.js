'use strict';
/**
 * Tests the ingestion batch history handlers (src/routes/ingestion-batches.js) against a fake
 * database that records the SQL it is given. Checks:
 *   - the list returns the agreed JSON shape, newest first, with the right paging
 *   - filters reach the database as parameters, never inside the SQL text
 *   - an empty history is an empty list, and bad input is refused before any query runs
 *   - a failed run keeps its error message and its empty file name
 *   - opening one batch returns its rejection details; an unknown id gives "not found"
 *     and a malformed id gives a validation error
 *   - the run status (following a run just asked for) returns only recent Admin batches, with the time as a
 *     parameter, refuses bad or old times before any query, and writes no audit entry
 * No real database or web server is used.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createIngestionBatchRoutes } = require('../src/routes/ingestion-batches');

const batchId = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const row = {
  batch_id: batchId,
  source_file: 'raw/transactions/2026/10/04/transactions_20261004.csv',
  start_time: new Date('2026-10-04T18:00:03Z'),
  end_time: new Date('2026-10-04T18:00:09Z'),
  status: 'PartiallySuccessful',
  records_processed: 40,
  records_accepted: 38,
  records_rejected: 2,
  triggered_by: 'EventDriven',
  error_message: null,
  checksum: 'a'.repeat(64),
  rejection_details: [{ row: 7, transactionId: batchId, reasons: ['amount: must be greater than zero'] }],
};

/** A fake db that records every statement and answers count and page queries. */
function fakeDb({ rows = [row], total = rows.length } = {}) {
  const calls = [];
  const audits = [];
  const answer = (sql, params) => {
    calls.push({ sql, params });
    if (/count\(\*\)/.test(sql)) return { rows: [{ count: total }] };
    if (/^SET TRANSACTION/.test(sql)) return { rows: [] };
    return { rows };
  };
  return {
    calls,
    audits,
    query: async (sql, params) => answer(sql, params),
    withTransaction: async (fn) => fn({ query: async (sql, params) => answer(sql, params) }),
    writeAudit: async (tx, entry) => {
      assert.equal(typeof tx.query, 'function', 'the audit entry is written with the transaction');
      audits.push(entry);
    },
  };
}

function fakeRes() {
  return { body: undefined, json(b) { this.body = b; return this; } };
}

async function runList(db, query = {}) {
  const res = fakeRes();
  await createIngestionBatchRoutes({ db }).list({ query, user: { userId: ADMIN } }, res);
  return res.body;
}

test('list returns the page in the documented shape, without rejection details', async () => {
  const body = await runList(fakeDb());
  assert.deepEqual(body, {
    items: [{
      batchId,
      sourceFile: 'raw/transactions/2026/10/04/transactions_20261004.csv',
      startTime: '2026-10-04T18:00:03.000Z',
      endTime: '2026-10-04T18:00:09.000Z',
      status: 'PartiallySuccessful',
      recordsProcessed: 40,
      recordsAccepted: 38,
      recordsRejected: 2,
      triggeredBy: 'EventDriven',
      errorMessage: null,
    }],
    page: 1,
    pageSize: 20,
    totalItems: 1,
  });
  assert.equal(body.items[0].rejectionDetails, undefined);
});

test('list is newest first, paged with LIMIT and OFFSET, inside one snapshot', async () => {
  const db = fakeDb({ total: 120 });
  const body = await runList(db, { page: '3', pageSize: '10' });
  assert.equal(body.totalItems, 120);
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /ORDER BY start_time DESC, batch_id DESC/);
  assert.deepEqual(page.params.slice(-2), [10, 20]);
  assert.match(db.calls[0].sql, /REPEATABLE READ/);
});

test('list passes status and date filters as parameters, never in the SQL text', async () => {
  const db = fakeDb();
  await runList(db, { status: 'Failed', from: '2026-10-01', to: '2026-10-04' });
  const page = db.calls.find((c) => /ORDER BY/.test(c.sql));
  assert.match(page.sql, /status = \$1 AND start_time >= \$2 AND start_time <= \$3/);
  assert.equal(page.params[0], 'Failed');
  assert.equal(page.params[1].toISOString(), '2026-10-01T00:00:00.000Z');
  assert.equal(page.params[2].toISOString(), '2026-10-04T23:59:59.999Z');
  assert.ok(!page.sql.includes('Failed'));
});

test('list with no batches is an empty list, not an error', async () => {
  const body = await runList(fakeDb({ rows: [], total: 0 }));
  assert.deepEqual(body, { items: [], page: 1, pageSize: 20, totalItems: 0 });
});

test('list rejects bad query values before touching the database', async () => {
  const db = fakeDb();
  await assert.rejects(runList(db, { status: 'Done' }), { code: 'VALIDATION_FAILED' });
  await assert.rejects(runList(db, { pageSize: '500' }), { code: 'VALIDATION_FAILED' });
  assert.equal(db.calls.length, 0);
});

test('a failed run keeps its null file and its error message', async () => {
  const failed = { ...row, status: 'Failed', source_file: null, checksum: null, error_message: 'SFTP connection failed' };
  const body = await runList(fakeDb({ rows: [failed] }));
  assert.equal(body.items[0].sourceFile, null);
  assert.equal(body.items[0].errorMessage, 'SFTP connection failed');
});

test('detail returns the batch with checksum and rejection details', async () => {
  const res = fakeRes();
  await createIngestionBatchRoutes({ db: fakeDb() }).detail({ params: { batchId }, user: { userId: ADMIN } }, res);
  assert.equal(res.body.checksum, 'a'.repeat(64));
  assert.deepEqual(res.body.rejectionDetails, row.rejection_details);
  assert.equal(res.body.recordsRejected, 2);
});

test('detail copes with rejection details stored as text, and with none', async () => {
  const asText = { ...row, rejection_details: JSON.stringify(row.rejection_details) };
  const res1 = fakeRes();
  await createIngestionBatchRoutes({ db: fakeDb({ rows: [asText] }) }).detail({ params: { batchId }, user: { userId: ADMIN } }, res1);
  assert.equal(res1.body.rejectionDetails.length, 1);
  const res2 = fakeRes();
  await createIngestionBatchRoutes({ db: fakeDb({ rows: [{ ...row, rejection_details: null }] }) })
    .detail({ params: { batchId }, user: { userId: ADMIN } }, res2);
  assert.deepEqual(res2.body.rejectionDetails, []);
});

test('detail: an unknown batch is NOT_FOUND and a malformed id is VALIDATION_FAILED', async () => {
  const routes = createIngestionBatchRoutes({ db: fakeDb({ rows: [] }) });
  await assert.rejects(routes.detail({ params: { batchId }, user: { userId: ADMIN } }, fakeRes()), { code: 'NOT_FOUND' });
  const db = fakeDb();
  await assert.rejects(
    createIngestionBatchRoutes({ db }).detail({ params: { batchId: "1; DROP TABLE x" }, user: { userId: ADMIN } }, fakeRes()),
    { code: 'VALIDATION_FAILED' },
  );
  assert.equal(db.calls.length, 0);
});

test('reading the list writes one Read audit entry for the Admin, in the same transaction', async () => {
  const db = fakeDb();
  await runList(db, { status: 'Failed' });
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: 'ingestion-batches:list', agentId: ADMIN }]);
});

test('a refused list request writes no audit entry', async () => {
  const db = fakeDb();
  await assert.rejects(runList(db, { status: 'Done' }), { code: 'VALIDATION_FAILED' });
  assert.deepEqual(db.audits, []);
});

test('opening a batch writes a Read audit entry with the batch id', async () => {
  const db = fakeDb();
  const res = fakeRes();
  await createIngestionBatchRoutes({ db }).detail({ params: { batchId }, user: { userId: ADMIN } }, res);
  assert.deepEqual(db.audits, [{ crudAction: 'Read', entityId: batchId, agentId: ADMIN, afterValue: { resource: 'ingestion-batch' } }]);
  assert.equal(res.body.batchId, batchId);
});

test('a batch that is not found, or a malformed id, writes no audit entry', async () => {
  const missing = fakeDb({ rows: [] });
  await assert.rejects(
    createIngestionBatchRoutes({ db: missing }).detail({ params: { batchId }, user: { userId: ADMIN } }, fakeRes()),
    { code: 'NOT_FOUND' },
  );
  assert.deepEqual(missing.audits, []);

  const malformed = fakeDb();
  await assert.rejects(
    createIngestionBatchRoutes({ db: malformed }).detail({ params: { batchId: 'nope' }, user: { userId: ADMIN } }, fakeRes()),
    { code: 'VALIDATION_FAILED' },
  );
  assert.deepEqual(malformed.audits, []);
});

test('if the audit entry cannot be written the read fails, and nothing is returned', async () => {
  const db = fakeDb();
  db.writeAudit = async () => {
    throw new Error('audit_log is not writable');
  };
  const res = fakeRes();
  await assert.rejects(
    createIngestionBatchRoutes({ db }).detail({ params: { batchId }, user: { userId: ADMIN } }, res),
    /audit_log is not writable/,
  );
  assert.equal(res.body, undefined);
});

// ---- Run status: the Ingestion Runs window following a run the Admin has just asked for ----
const NOW = new Date('2026-11-03T02:00:00Z');
async function runStatus(db, query) {
  const res = fakeRes();
  await createIngestionBatchRoutes({ db, now: () => NOW }).runStatus({ query, user: { userId: ADMIN } }, res);
  return res.body;
}

test('run status returns the Admin batches since the time, in the list shape, and writes no audit entry', async () => {
  const db = fakeDb();
  const body = await runStatus(db, { since: '2026-11-03T01:59:40.000Z' });
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].batchId, batchId);
  assert.equal(body.items[0].rejectionDetails, undefined, 'summaries only, like the list');
  assert.equal(db.calls.length, 1, 'one query');
  assert.match(db.calls[0].sql, /WHERE start_time >= \$1 AND triggered_by = 'Admin'/);
  assert.match(db.calls[0].sql, /LIMIT 100/);
  assert.deepEqual(db.calls[0].params, [new Date('2026-11-03T01:59:40.000Z')], 'the time is a parameter, never in the SQL text');
  assert.deepEqual(db.audits, [], 'checking on a run is not an audited read');
});

test('run status accepts a time without milliseconds, and one a moment in the future', async () => {
  for (const since of ['2026-11-03T01:59:40Z', '2026-11-03T02:00:05.5Z']) {
    assert.equal((await runStatus(fakeDb(), { since })).items.length, 1, since);
  }
});

test('run status refuses a missing, malformed, impossible or old time before any query', async () => {
  for (const since of [undefined, '', 'yesterday', '2026-11-03', '2026-11-03T01:59:40+08:00', '2026-02-30T01:59:40Z',
    ['2026-11-03T01:59:40Z'], '2026-11-03T01:44:59Z', '1970-01-01T00:00:00Z']) {
    const db = fakeDb();
    await assert.rejects(runStatus(db, { since }), (err) => err.code === 'VALIDATION_FAILED' && err.details?.[0]?.field === 'since', String(since));
    assert.equal(db.calls.length, 0, `${since}: nothing was queried`);
    assert.equal(db.audits.length, 0);
  }
});

test('run status accepts exactly the edge of the 15-minute window', async () => {
  assert.equal((await runStatus(fakeDb(), { since: '2026-11-03T01:45:00Z' })).items.length, 1);
});
