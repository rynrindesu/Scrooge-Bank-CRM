'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogger } = require('@crm/shared/logging');
const { createHandler } = require('../src/handler');

const CLIENT_ID  = 'c1c1c1c1-0000-0000-0000-000000000001';
const REQUEST_ID = 'r1r1r1r1-0000-0000-0000-000000000001';
const AWS_REQUEST_ID = 'aws-0000-0000-0000-000000000001';

const lambdaContext = { awsRequestId: AWS_REQUEST_ID };

function sqsRecord(body, messageId = 'msg-0000-0001') {
  return {
    messageId,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

function eventOf(...records) {
  return { Records: records };
}

function setup(behaviour = async () => {}) {
  const calls = [];
  const lines = [];
  const logger = createLogger({
    service: 'test-case-summary',
    write: (line) => lines.push(JSON.parse(line)),
  });
  const handler = createHandler({
    processSummary: async (msg) => {
      calls.push(msg);
      return behaviour(msg);
    },
    logger,
  });
  return { handler, calls, lines };
}

test('processes a valid message and calls processSummary with clientId', async () => {
  const { handler, calls } = setup();
  await handler(eventOf(sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID })), lambdaContext);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].clientId, CLIENT_ID);
});

test('returns undefined on success so SQS acknowledges the message', async () => {
  const { handler } = setup();
  const result = await handler(
    eventOf(sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID })),
    lambdaContext,
  );
  assert.equal(result, undefined);
});

test('logs requested and complete at info level', async () => {
  const { handler, lines } = setup();
  await handler(eventOf(sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID })), lambdaContext);
  const messages = lines.map((l) => l.message);
  assert.ok(messages.some((m) => m === 'Case summary requested'));
  assert.ok(messages.some((m) => m === 'Case summary complete'));
  assert.ok(lines.every((l) => l.level === 'info'));
});

test('falls back to awsRequestId when message has no requestId', async () => {
  const { handler, calls } = setup();
  await handler(eventOf(sqsRecord({ clientId: CLIENT_ID })), lambdaContext);
  assert.equal(calls.length, 1);
});

test('throws and rethrows when processSummary fails so SQS retries', async () => {
  const boom = new Error('bedrock timeout');
  const { handler, calls, lines } = setup(async () => { throw boom; });
  await assert.rejects(
    handler(eventOf(sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID })), lambdaContext),
    (err) => err === boom,
  );
  assert.equal(calls.length, 1);
  const errLine = lines.find((l) => l.level === 'error');
  assert.ok(errLine, 'must log the error');
  assert.equal(errLine.message, 'Case summary generation failed');
  assert.doesNotMatch(JSON.stringify(lines), /bedrock timeout/, 'error message must not be logged');
});

test('logs only errorName and errorCode, never the error message', async () => {
  const leaky = Object.assign(new Error('LEAKY-DATA secret=hunter2'), { name: 'BedrockError', code: 'ThrottlingException' });
  const { handler, lines } = setup(async () => { throw leaky; });
  await assert.rejects(handler(eventOf(sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID })), lambdaContext));
  const errLine = lines.find((l) => l.level === 'error');
  assert.equal(errLine.errorName, 'BedrockError');
  assert.equal(errLine.errorCode, 'ThrottlingException');
  assert.doesNotMatch(JSON.stringify(lines), /LEAKY-DATA|hunter2/);
});

test('throws when Records is missing or not an array', async () => {
  const { handler } = setup();
  for (const event of [undefined, null, {}, { Records: null }, { Records: 'x' }]) {
    await assert.rejects(handler(event, lambdaContext));
  }
});

test('empty Records array is a no-op', async () => {
  const { handler, calls, lines } = setup();
  await handler(eventOf(), lambdaContext);
  assert.equal(calls.length, 0);
  assert.equal(lines.length, 0);
});

test('throws when body is not valid JSON', async () => {
  const { handler, calls } = setup();
  await assert.rejects(handler(eventOf(sqsRecord('{not json}')), lambdaContext));
  assert.equal(calls.length, 0);
});

test('throws when clientId is missing', async () => {
  const { handler, calls } = setup();
  await assert.rejects(handler(eventOf(sqsRecord({ requestId: REQUEST_ID })), lambdaContext));
  assert.equal(calls.length, 0);
});

test('a processing error stops the batch before later records run', async () => {
  let runs = 0;
  const { handler } = setup(async () => {
    runs += 1;
    throw new Error('fail');
  });
  await assert.rejects(
    handler(
      eventOf(
        sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID }),
        sqsRecord({ clientId: CLIENT_ID, requestId: REQUEST_ID }, 'msg-0000-0002'),
      ),
      lambdaContext,
    ),
  );
  assert.equal(runs, 1);
});

test('the Lambda entry point exports a handler function', () => {
  const entry = require('../index');
  assert.equal(typeof entry.handler, 'function');
});
