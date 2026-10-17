'use strict';
// IDT-95: the "Pending verification" list, GET /api/onboarding/jobs.
// The database is faked here, so these tests cover access rules, validation and
// paging arithmetic. tests/integration/list-jobs.test.js runs the SQL for real.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');
const { createJobs } = require('../../src/jobs');

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const tokens = {
  agent: { sub: AGENT_ID, username: 'agent1', 'cognito:groups': ['Agent'], client_id: 'web' },
  admin: { sub: ADMIN_ID, username: 'admin1', 'cognito:groups': ['Admin'], client_id: 'web' },
};
const verifier = {
  verify: async (token) => {
    if (!tokens[token]) throw new Error('bad signature');
    return tokens[token];
  },
};

function jobRow(n, overrides = {}) {
  const at = new Date(Date.UTC(2026, 9, 12, 8, n));
  return {
    job_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, doc_type: 'NRIC',
    s3_object_key: 'unused', manual_fields: {}, extracted_fields: null, overall_confidence: '91.50',
    status: 'ManualReview', extraction_error: null, discarded_reason: null, client_id: null,
    created_by: AGENT_ID, created_at: at, updated_at: at, confirmed_at: null, discarded_at: null,
    total_items: '0', ...overrides,
  };
}

/**
 * Records every query and answers the list query with `rows` and the
 * past-the-end count query with `total`. The list runs in one transaction
 * with its Read audit row, so both go through `tx`.
 */
function fakeDb({ rows = [], total = 0 } = {}) {
  const calls = [];
  const audit = [];
  const tx = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/count\(\*\) OVER \(\)/.test(sql)) return { rows };
      if (/^SELECT count\(\*\)::integer AS total/.test(sql)) return { rows: [{ total }] };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return {
    calls,
    audit,
    withTransaction: async (fn) => fn(tx),
    async writeAudit(auditTx, entry) {
      assert.equal(auditTx, tx, 'audit must use the list transaction');
      audit.push(entry);
    },
    query: async () => assert.fail('the list must run inside its audit transaction'),
  };
}

async function startApp(db) {
  const jobs = createJobs({ db, storage: { presignUpload: async () => assert.fail('no upload on list') } });
  const server = createApp({ verifier, checkActive: async () => true, jobs }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, token) => fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { get, close: () => new Promise((resolve) => server.close(resolve)) };
}

let app;
test.afterEach(() => app?.close());

async function list(query, { token = 'agent', db = fakeDb() } = {}) {
  app = await startApp(db);
  const res = await app.get(`/api/onboarding/jobs${query}`, token);
  return { res, body: await res.json(), db };
}

test('the dashboard call returns the agent\'s pending jobs in the STD-API-08 list shape', async () => {
  const rows = [jobRow(1, { total_items: '2' }), jobRow(2, { status: 'ExtractionReady', total_items: '2' })];
  const { res, body, db } = await list('?status=ManualReview,ExtractionReady', { db: fakeDb({ rows }) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 20);
  assert.equal(body.totalItems, 2);
  assert.deepEqual(body.items.map((j) => [j.jobId, j.status]), [[rows[0].job_id, 'ManualReview'], [rows[1].job_id, 'ExtractionReady']]);
  // Items are summaries; the helper column is not leaked.
  assert.equal(body.items[0].overallConfidence, 91.5);
  assert.equal(body.items[0].createdAt, '2026-10-12T08:01:00.000Z');
  assert.equal('total_items' in body.items[0], false);
  assert.equal('totalItems' in body.items[0], false);

  const [{ sql, params }] = db.calls;
  assert.match(sql, /WHERE created_by = \$1 AND status = ANY\(\$2::text\[\]\)/);
  assert.match(sql, /ORDER BY created_at, job_id/);
  assert.deepEqual(params, [AGENT_ID, ['ManualReview', 'ExtractionReady'], 20, 0]);
});

test('items are summaries: the extracted name, but no draft fields or ID numbers', async () => {
  const rows = [jobRow(1, { client_name: 'TAN AH KOW', total_items: '2' }), jobRow(2, { client_name: null, total_items: '2' })];
  const { body, db } = await list('', { db: fakeDb({ rows }) });
  assert.deepEqual(body.items[0], {
    jobId: rows[0].job_id, docType: 'NRIC', status: 'ManualReview', clientName: 'TAN AH KOW',
    overallConfidence: 91.5, createdBy: AGENT_ID,
    createdAt: '2026-10-12T08:01:00.000Z', updatedAt: '2026-10-12T08:01:00.000Z',
  });
  // Before extraction finishes there is no name yet.
  assert.equal(body.items[1].clientName, null);
  // The draft columns are never selected, so they can't leak into a list.
  assert.doesNotMatch(db.calls[0].sql, /SELECT \*|manual_fields|extracted_fields AS|s3_object_key/);
});

test('each list request writes one Read audit row with the filter applied', async () => {
  const { db } = await list('?status=ManualReview,ExtractionReady&page=2&pageSize=5', { db: fakeDb({ total: 0 }) });
  assert.deepEqual(db.audit, [{
    crudAction: 'Read', entityId: 'onboarding_jobs:list', agentId: AGENT_ID,
    afterValue: { statuses: ['ManualReview', 'ExtractionReady'], agentId: AGENT_ID, page: 2, pageSize: 5 },
  }]);
});

test('an Admin listing every agent is audited under the Admin, with agentId null', async () => {
  const { db } = await list('', { token: 'admin' });
  assert.equal(db.audit.length, 1);
  assert.equal(db.audit[0].agentId, ADMIN_ID);
  assert.equal(db.audit[0].afterValue.agentId, null);
});

test('an agent always gets only their own jobs, even with no agentId', async () => {
  const { res, db } = await list('');
  assert.equal(res.status, 200);
  assert.match(db.calls[0].sql, /WHERE created_by = \$1\s/);
  assert.equal(db.calls[0].params[0], AGENT_ID);
});

test('an agent may pass their own agentId, but another agent\'s gets 403 and no query', async () => {
  assert.equal((await list(`?agentId=${AGENT_ID}`)).res.status, 200);
  await app.close();
  const { res, body, db } = await list(`?agentId=${OTHER_AGENT_ID}`);
  assert.equal(res.status, 403);
  assert.equal(body.error.code, 'FORBIDDEN');
  assert.equal(db.calls.length, 0);
  assert.equal(db.audit.length, 0);
});

test('an Admin lists every agent\'s jobs, or one agent\'s with agentId', async () => {
  const all = await list('?status=ManualReview', { token: 'admin' });
  assert.equal(all.res.status, 200);
  assert.doesNotMatch(all.db.calls[0].sql, /WHERE created_by/);
  assert.deepEqual(all.db.calls[0].params, [['ManualReview'], 20, 0]);
  await app.close();

  const one = await list(`?agentId=${OTHER_AGENT_ID}`, { token: 'admin' });
  assert.equal(one.res.status, 200);
  assert.deepEqual(one.db.calls[0].params, [OTHER_AGENT_ID, 20, 0]);
});

test('page and pageSize become LIMIT and OFFSET', async () => {
  const { body, db } = await list('?page=3&pageSize=10', { db: fakeDb({ rows: [jobRow(21, { total_items: '21' })] }) });
  assert.deepEqual([body.page, body.pageSize, body.totalItems], [3, 10, 21]);
  assert.deepEqual(db.calls[0].params.slice(-2), [10, 20]);
  assert.equal(db.calls.length, 1, 'the total comes from the same query');
});

test('a page past the end is empty but still reports the real total', async () => {
  const { res, body, db } = await list('?page=9&pageSize=10&status=ManualReview', { db: fakeDb({ rows: [], total: 21 }) });
  assert.equal(res.status, 200);
  assert.deepEqual(body.items, []);
  assert.equal(body.totalItems, 21);
  // Same filter and parameters, without LIMIT/OFFSET.
  assert.match(db.calls[1].sql, /WHERE created_by = \$1 AND status = ANY\(\$2::text\[\]\)$/);
  assert.deepEqual(db.calls[1].params, [AGENT_ID, ['ManualReview']]);
});

test('no jobs at all: an empty first page with totalItems 0 and a single query', async () => {
  const { body, db } = await list('');
  assert.deepEqual(body, { items: [], page: 1, pageSize: 20, totalItems: 0 });
  assert.equal(db.calls.length, 1);
});

for (const [query, field] of [
  ['?status=Pending', 'status'],
  ['?status=manualreview', 'status'],
  ['?status=', 'status'],
  ['?status=ManualReview,', 'status'],
  ['?status=ManualReview&status=ExtractionReady', 'status'],
  ['?agentId=agent1', 'agentId'],
  ['?page=0', 'page'],
  ['?page=-1', 'page'],
  ['?pageSize=101', 'pageSize'],
  ['?pageSize=1.5', 'pageSize'],
  ['?pageSize=abc', 'pageSize'],
  ['?createdBy=x', 'createdBy'],
]) {
  test(`${query} gets 400 VALIDATION_FAILED on ${field}`, async () => {
    const { res, body, db } = await list(query);
    assert.equal(res.status, 400);
    assert.equal(body.error.code, 'VALIDATION_FAILED');
    assert.equal(body.error.details[0].field, field);
    assert.equal(db.calls.length, 0);
    assert.equal(db.audit.length, 0);
  });
}

test('repeated statuses are sent once; pageSize 100 is allowed', async () => {
  const { res, db } = await list('?status=ManualReview,ManualReview&pageSize=100');
  assert.equal(res.status, 200);
  assert.deepEqual(db.calls[0].params, [AGENT_ID, ['ManualReview'], 100, 0]);
});

test('without a token the list is 401', async () => {
  const { res, db } = await list('', { token: null });
  assert.equal(res.status, 401);
  assert.equal(db.calls.length, 0);
});
