'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCaseSummaryHandler } = require('../src/snapshot');

const CLIENT_ID = 'c0000000-0000-4000-8000-000000000001';
const AGENT_ID = 'a0000000-0000-4000-8000-000000000001';
const INSIGHT_ID = 'd0000000-0000-4000-8000-000000000002';
const MINUTE = 60 * 1000;

class FakeAppError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// `fresh` is the cache query's row, `latest` the newest request for the client.
function setup({ fresh, latest, query = {}, insertError, sendError } = {}) {
  const sql = [];
  const audits = [];
  const changes = [];
  const sent = [];
  const txQueries = [];
  const pool = {
    query: async (text) => {
      sql.push(text);
      if (text.includes("ci.status = 'Ready'")) return { rows: fresh ? [fresh] : [] };
      if (text.includes('has_newer_interaction')) return { rows: latest ? [latest] : [] };
      return { rows: [] };
    },
  };
  const handler = createCaseSummaryHandler({
    callService: async () => ({ data: { clientId: CLIENT_ID, assignedAgentId: AGENT_ID } }),
    getPool: async () => pool,
    writeAudit: async (_, entry) => { audits.push(entry); },
    auditChanges: async (_, change) => { changes.push(change); },
    withTransaction: async (fn) => fn({
      query: async (text, params) => {
        txQueries.push({ text, params });
        if (text.includes('INSERT INTO client_insight')) {
          if (insertError) throw insertError;
          return { rows: [{ insight_id: INSIGHT_ID, client_id: CLIENT_ID, status: 'Queued' }] };
        }
        return { rows: [{ insight_id: query.updatedId ?? latest?.insight_id }] };
      },
    }),
    isUniqueViolation: (err) => err?.code === '23505',
    AppError: FakeAppError,
    getSQSClient: () => ({
      send: async (cmd) => {
        if (sendError) throw sendError;
        sent.push(cmd.input);
      },
    }),
  });
  return { handler, sql, audits, changes, sent, txQueries };
}

async function call(handler, { retry } = {}) {
  const req = { params: { clientId: CLIENT_ID }, query: retry ? { retry: 'true' } : {}, user: { userId: AGENT_ID, role: 'Agent' }, id: 'req-1' };
  const out = { statusCode: 200, body: undefined };
  const res = {
    status(code) { out.statusCode = code; return this; },
    json(body) { out.body = body; return this; },
  };
  await handler(req, res);
  return out;
}

const READ_RESULTS = (audits) => audits.filter((a) => a.crudAction === 'Read').map((a) => a.afterValue.result);
const row = (status, ageMs, extra = {}) => ({ insight_id: INSIGHT_ID, status, created_at: new Date(Date.now() - ageMs), has_newer_interaction: false, ...extra });

process.env.CASE_SUMMARY_QUEUE_URL = 'https://sqs.example/crm-case-summary-queue.fifo';

test('a fresh Ready row is returned and nothing is queued', async () => {
  const fresh = { insight_id: INSIGHT_ID, client_id: CLIENT_ID, summary: 'Text', generated_at: new Date(), model_version: 'm' };
  const { handler, sent, audits } = setup({ fresh });
  const out = await call(handler);
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.summary, 'Text');
  assert.equal(sent.length, 0);
  assert.deepEqual(READ_RESULTS(audits), ['cache_hit']);
});

test('with no request yet, a Queued row is saved and a message sent with the request id', async () => {
  const { handler, sent, audits, txQueries } = setup();
  const out = await call(handler);
  assert.equal(out.statusCode, 202);
  assert.deepEqual(out.body, { status: 'queued' });
  assert.match(txQueries[0].text, /INSERT INTO client_insight/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].MessageGroupId, CLIENT_ID);
  assert.equal(sent[0].MessageDeduplicationId, INSIGHT_ID);
  assert.deepEqual(JSON.parse(sent[0].MessageBody), { clientId: CLIENT_ID, insightId: INSIGHT_ID, requestId: 'req-1' });
  assert.ok(audits.some((a) => a.crudAction === 'Create' && a.entityId === INSIGHT_ID));
  assert.deepEqual(READ_RESULTS(audits), ['queued']);
});

test('a recent Queued row returns 202 without sending another message', async () => {
  const { handler, sent, txQueries } = setup({ latest: row('Queued', 2 * MINUTE) });
  const out = await call(handler);
  assert.equal(out.statusCode, 202);
  assert.equal(sent.length, 0);
  assert.equal(txQueries.length, 0);
});

test('a Queued row older than ten minutes is marked Failed and the failure is returned', async () => {
  const { handler, sent, changes } = setup({ latest: row('Queued', 11 * MINUTE) });
  const out = await call(handler);
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.status, 'failed');
  assert.equal(sent.length, 0);
  assert.deepEqual(changes[0].after, { status: 'Failed' });
});

test('a Failed row is returned as failed without queuing again', async () => {
  const { handler, sent, audits } = setup({ latest: row('Failed', 30 * MINUTE) });
  const out = await call(handler);
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.status, 'failed');
  assert.equal(typeof out.body.message, 'string');
  assert.equal(sent.length, 0);
  assert.deepEqual(READ_RESULTS(audits), ['failed']);
});

test('retry=true queues a new request after a failure', async () => {
  const { handler, sent } = setup({ latest: row('Failed', 30 * MINUTE) });
  const out = await call(handler, { retry: true });
  assert.equal(out.statusCode, 202);
  assert.equal(sent.length, 1);
});

test('a new interaction since the failure queues a new request without retry', async () => {
  const { handler, sent } = setup({ latest: row('Failed', 30 * MINUTE, { has_newer_interaction: true }) });
  const out = await call(handler);
  assert.equal(out.statusCode, 202);
  assert.equal(sent.length, 1);
});

test('an expired Ready row is replaced by a new request', async () => {
  const { handler, sent } = setup({ latest: row('Ready', 48 * 60 * MINUTE) });
  const out = await call(handler);
  assert.equal(out.statusCode, 202);
  assert.equal(sent.length, 1);
});

test('losing the race to queue returns 202 and sends nothing', async () => {
  const { handler, sent } = setup({ insertError: Object.assign(new Error('duplicate'), { code: '23505' }) });
  const out = await call(handler);
  assert.equal(out.statusCode, 202);
  assert.equal(sent.length, 0);
});

test('an SQS failure marks the row Failed and throws', async () => {
  const boom = new Error('sqs down');
  const { handler, changes } = setup({ sendError: boom, query: { updatedId: INSIGHT_ID } });
  await assert.rejects(call(handler), (err) => err === boom);
  assert.deepEqual(changes[0].after, { status: 'Failed' });
});

test('an unassigned Agent is refused before anything is queued', async () => {
  const handler = createCaseSummaryHandler({
    callService: async () => ({ data: { clientId: CLIENT_ID, assignedAgentId: 'someone-else' } }),
    getPool: async () => assert.fail('must not reach the database'),
    AppError: FakeAppError,
  });
  await assert.rejects(call(handler), (err) => err.code === 'FORBIDDEN');
});
