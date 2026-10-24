'use strict';
/**
 * Tests POST /api/transactions/ingest (src/routes/ingestion-trigger.js, src/lib/ingestion-queue.js). No AWS and no
 * database are used: the queue and the database are fakes. Checks:
 *   - only an Admin may call it: no token is 401, an Agent or a service token is 403
 *   - an Admin gets 202 { status: "queued", requestId }, and exactly one message is sent, in the shape the daily
 *     schedule uses, with triggeredBy "Admin", the Admin's own user ID as requestedBy, and the same requestId
 *   - that message is accepted by the ingestion Lambda's own message parser (so the two cannot drift apart)
 *   - the request is audited once, in the same transaction as the send, and a failed send rolls the audit row back
 *   - a missing queue address or a failing SQS call is a safe 503, with no AWS details in the answer
 *   - the real sender builds the right SQS call and never leaks the cause
 * Real SQS is not used: the Lambda side is covered by the ingestion Lambda's own tests.
 */
process.env.COGNITO_SERVICE_CLIENT_IDS = 'internal';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('@crm/shared');
const { createApp } = require('../src/app');
const { createIngestionQueue, QUEUE_ERROR_MESSAGE } = require('../src/lib/ingestion-queue');
const { parseMessage } = require('../lambdas/ingestion/src/message');

const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const payloads = {
  admin: { sub: ADMIN_ID, iat: 100, client_id: 'web', 'cognito:groups': ['Admin'] },
  rootAdmin: { sub: ADMIN_ID, iat: 100, client_id: 'web', 'cognito:groups': ['RootAdmin'] },
  agent: { sub: '33333333-3333-4333-8333-333333333333', iat: 100, client_id: 'web', 'cognito:groups': ['Agent'] },
  service: { client_id: 'internal', scope: 'crm/internal' },
};
const verifier = {
  verify: async (token) => {
    if (!payloads[token]) throw new Error('bad signature');
    return payloads[token];
  },
};

/** A fake database and queue that record the order of what happens, and can be told to fail on send. */
function fakes({ failSend = false } = {}) {
  const events = [];
  const sent = [];
  const audits = [];
  const queue = {
    send: async (message) => {
      events.push('send');
      // The real sender turns any SQS failure into this one safe error and logs the cause.
      if (failSend) throw new AppError('DEPENDENCY_UNAVAILABLE', QUEUE_ERROR_MESSAGE);
      sent.push(message);
    },
  };
  const db = {
    withTransaction: async (fn) => {
      const pending = [];
      try {
        const result = await fn({ pending });
        audits.push(...pending); // "commit": the audit rows become permanent only if the function finished
        events.push('commit');
        return result;
      } catch (err) {
        events.push('rollback');
        throw err;
      }
    },
    writeAudit: async (tx, entry) => {
      events.push('audit');
      tx.pending.push(entry);
    },
  };
  return { db, queue, events, sent, audits };
}

async function withServer(fake, fn) {
  const app = createApp({ db: fake.db, verifier, checkActive: async () => true, ingestionQueue: fake.queue });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve(s)));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (token, body) => {
    const res = await fetch(`${base}/api/transactions/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await fn(post);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
const errorCode = (res) => res.body.error?.code ?? res.body.code;

test('only an Admin may re-trigger ingestion: 401 without a token, 403 for an Agent or a service token', async () => {
  const fake = fakes();
  await withServer(fake, async (post) => {
    assert.equal((await post(undefined)).status, 401);
    assert.equal((await post('tampered')).status, 401);
    const agent = await post('agent');
    assert.equal(agent.status, 403);
    assert.equal(errorCode(agent), 'FORBIDDEN');
    assert.equal((await post('service')).status, 403);
  });
  assert.deepEqual(fake.sent, [], 'nothing was queued for a refused caller');
  assert.deepEqual(fake.audits, []);
});

test('an Admin (or a RootAdmin) gets 202 queued, and exactly one message is sent in the scheduled-run shape', async () => {
  for (const token of ['admin', 'rootAdmin']) {
    const fake = fakes();
    await withServer(fake, async (post) => {
      const res = await post(token);
      assert.equal(res.status, 202);
      assert.equal(res.body.status, 'queued');
      assert.match(res.body.requestId, UUID);
      assert.equal(fake.sent.length, 1);
      assert.deepEqual(fake.sent[0], { triggeredBy: 'Admin', requestedBy: ADMIN_ID, requestId: res.body.requestId });
    });
  }
});

test('the identity comes from the token, never from the request body', async () => {
  const fake = fakes();
  await withServer(fake, async (post) => {
    const res = await post('admin', { triggeredBy: 'EventDriven', requestedBy: 'someone-else', requestId: 'not-a-uuid' });
    assert.equal(res.status, 202);
    assert.deepEqual(fake.sent[0], { triggeredBy: 'Admin', requestedBy: ADMIN_ID, requestId: res.body.requestId });
  });
});

test('the message is accepted by the ingestion Lambda\'s own parser, and is recorded as an Admin run', async () => {
  const fake = fakes();
  await withServer(fake, async (post) => {
    const res = await post('admin');
    const parsed = parseMessage({ messageId: 'm-1', body: JSON.stringify(fake.sent[0]) });
    assert.equal(parsed.triggeredBy, 'Admin');
    assert.equal(parsed.requestedBy, ADMIN_ID);
    assert.equal(parsed.requestId, res.body.requestId);
  });
});

test('the request is audited once, before the send and in the same transaction', async () => {
  const fake = fakes();
  await withServer(fake, async (post) => {
    const res = await post('admin');
    assert.deepEqual(fake.events, ['audit', 'send', 'commit']);
    assert.deepEqual(fake.audits, [{
      crudAction: 'Create',
      entityId: res.body.requestId,
      agentId: ADMIN_ID,
      afterValue: { action: 'IngestionRequested', triggeredBy: 'Admin' },
    }]);
  });
});

test('a failed send is a safe 503 and the audit row is rolled back', async () => {
  const fake = fakes({ failSend: true });
  await withServer(fake, async (post) => {
    const res = await post('admin');
    assert.equal(res.status, 503);
    assert.equal(errorCode(res), 'DEPENDENCY_UNAVAILABLE');
    assert.equal(res.body.error.message, QUEUE_ERROR_MESSAGE);
  });
  assert.deepEqual(fake.events, ['audit', 'send', 'rollback']);
  assert.deepEqual(fake.audits, [], 'nothing was committed');
});

// ---------- the real sender, with a fake SQS client ----------

test('the sender puts the message on the configured queue as JSON', async () => {
  const calls = [];
  const queue = createIngestionQueue({ queueUrl: 'https://sqs.example/123/crm-ingestion-queue', client: { send: async (command) => { calls.push(command); } } });
  const message = { triggeredBy: 'Admin', requestedBy: ADMIN_ID, requestId: '11111111-1111-4111-8111-111111111111' };
  await queue.send(message);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.QueueUrl, 'https://sqs.example/123/crm-ingestion-queue');
  assert.deepEqual(JSON.parse(calls[0].input.MessageBody), message);
});

test('the sender turns a missing queue address or an SQS failure into one safe error', async () => {
  const saved = process.env.INGESTION_QUEUE_URL;
  delete process.env.INGESTION_QUEUE_URL;
  try {
    await assert.rejects(createIngestionQueue({ client: { send: async () => {} } }).send({}), (err) =>
      err.code === 'DEPENDENCY_UNAVAILABLE' && err.message === QUEUE_ERROR_MESSAGE);
    const failing = createIngestionQueue({ queueUrl: 'https://sqs.example/q', client: { send: async () => { throw new Error('AccessDenied arn:aws:sqs:secret'); } } });
    await assert.rejects(failing.send({}), (err) =>
      err.code === 'DEPENDENCY_UNAVAILABLE' && err.message === QUEUE_ERROR_MESSAGE && !/arn:|AccessDenied/.test(err.message));
  } finally {
    if (saved !== undefined) process.env.INGESTION_QUEUE_URL = saved;
  }
});
