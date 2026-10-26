'use strict';
/**
 * The two outside calls, without a network:
 *   - createRunQueue sends exactly the crm-scoring Lambda's "run" message (checked with the Lambda's
 *     own parser), drops a requestId that is not a UUID, and turns a missing queue or a failed send
 *     into DEPENDENCY_UNAVAILABLE
 *   - createClientLookup reads assignedAgentId and status, treats NOT_FOUND as "no such client",
 *     and fails closed on anything else
 */
process.env.LOG_LEVEL = 'error';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('@crm/shared');
const { createRunQueue } = require('../src/queue');
const { createClientLookup } = require('../src/clients');
const { parseMessage } = require('../lambdas/scoring/src/message');

const ADMIN = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REQUEST_ID = '99999999-9999-4999-8999-999999999999';

test('a batch run message is what the Lambda accepts', async () => {
  const sent = [];
  const queueRun = createRunQueue({ queueUrl: 'https://sqs.example/q', send: async (input) => sent.push(input) });
  await queueRun({ requestedBy: ADMIN, requestId: REQUEST_ID });
  assert.equal(sent[0].QueueUrl, 'https://sqs.example/q');
  assert.deepEqual(parseMessage({ body: sent[0].MessageBody }), {
    type: 'run', triggeredBy: 'Admin', requestedBy: ADMIN, clientId: null, requestId: REQUEST_ID,
  });
});

test('a single-client message carries the clientId; a requestId that is not a UUID is left out', async () => {
  const sent = [];
  const queueRun = createRunQueue({ queueUrl: 'q', send: async (input) => sent.push(input) });
  await queueRun({ requestedBy: ADMIN, clientId: CLIENT, requestId: 'from-a-proxy' });
  assert.deepEqual(JSON.parse(sent[0].MessageBody), { type: 'run', triggeredBy: 'Admin', requestedBy: ADMIN, clientId: CLIENT });
  assert.equal(parseMessage({ body: sent[0].MessageBody }).clientId, CLIENT);
});

test('no queue configured, or a failed send, is DEPENDENCY_UNAVAILABLE', async () => {
  const unavailable = (err) => err instanceof AppError && err.code === 'DEPENDENCY_UNAVAILABLE';
  await assert.rejects(createRunQueue({ queueUrl: '' })({ requestedBy: ADMIN }), unavailable);
  await assert.rejects(
    createRunQueue({ queueUrl: 'q', send: async () => { throw new Error('throttled'); } })({ requestedBy: ADMIN }),
    unavailable,
  );
});

test('the client lookup reads the profile with a short timeout, and NOT_FOUND means no client', async () => {
  const calls = [];
  const findClient = createClientLookup({
    baseUrl: 'http://clients.local/',
    call: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith(CLIENT)) return { data: { clientId: CLIENT, assignedAgentId: ADMIN, status: 'Active', fullName: 'x' } };
      throw new AppError('NOT_FOUND', 'Client not found');
    },
  });
  assert.deepEqual(await findClient(CLIENT), { assignedAgentId: ADMIN, status: 'Active' });
  assert.equal(calls[0].url, `http://clients.local/api/clients/${CLIENT}`);
  assert.deepEqual(calls[0].options, { timeoutMs: 3000, retries: 1 });
  assert.equal(await findClient('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), null);
});

test('the client lookup fails closed: no URL, refused or unreachable is DEPENDENCY_UNAVAILABLE', async () => {
  const unavailable = (err) => err instanceof AppError && err.code === 'DEPENDENCY_UNAVAILABLE';
  await assert.rejects(createClientLookup({ baseUrl: '' })(CLIENT), unavailable);
  for (const code of ['FORBIDDEN', 'DEPENDENCY_UNAVAILABLE', undefined]) {
    const findClient = createClientLookup({ baseUrl: 'http://x', call: async () => { throw Object.assign(new Error('no'), { code }); } });
    await assert.rejects(findClient(CLIENT), unavailable, String(code));
  }
});
