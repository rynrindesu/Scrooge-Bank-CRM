'use strict';
// App wiring: health, CORS, auth and error format (STD-HEALTH, STD-CORS, STD-AUTH, STD-ERR).
// Config is read once, so set the environment before loading the app.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'svc-client';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const DISABLED_ID = '22222222-2222-4222-8222-222222222222';
const tokens = {
  agent: { sub: AGENT_ID, username: 'agent1', 'cognito:groups': ['Agent'], client_id: 'web' },
  disabled: { sub: DISABLED_ID, username: 'gone', 'cognito:groups': ['Agent'], client_id: 'web' },
  service: { client_id: 'svc-client', scope: 'crm/internal' },
};
const verifier = {
  verify: async (token) => {
    if (!tokens[token]) throw new Error('bad signature');
    return tokens[token];
  },
};
const checkActive = async (userId) => userId !== DISABLED_ID;

let server;
let base;
test.before(async () => {
  // jobs: {} because these tests never reach a route handler.
  server = createApp({ verifier, checkActive, jobs: {} }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const call = (path, { token, ...init } = {}) => fetch(`${base}${path}`, {
  ...init,
  headers: { ...(token && { Authorization: `Bearer ${token}` }), ...init.headers },
});

test('GET /health needs no token and returns no data', async () => {
  const res = await call('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('a request without a token gets 401 UNAUTHENTICATED with a requestId', async () => {
  const res = await call('/api/onboarding/jobs');
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error.code, 'UNAUTHENTICATED');
  assert.ok(body.error.requestId);
  assert.equal(res.headers.get('x-request-id'), body.error.requestId);
});

test('an invalid token gets 401', async () => {
  const res = await call('/api/onboarding/jobs', { token: 'tampered' });
  assert.equal(res.status, 401);
});

test('a disabled user gets 401', async () => {
  const res = await call('/api/onboarding/jobs', { token: 'disabled' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'UNAUTHENTICATED');
});

test('a service token is refused on user endpoints (403)', async () => {
  const res = await call('/api/onboarding/jobs', { token: 'service' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, 'FORBIDDEN');
});

test('an unknown route with a valid token gets 404 NOT_FOUND', async () => {
  const res = await call('/api/onboarding/nothing-here', { token: 'agent' });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, 'NOT_FOUND');
});

test('an incoming X-Request-Id is echoed back', async () => {
  const id = '33333333-3333-4333-8333-333333333333';
  const res = await call('/api/onboarding/jobs', { headers: { 'X-Request-Id': id } });
  assert.equal(res.headers.get('x-request-id'), id);
});

test('responses are never cached', async () => {
  const res = await call('/api/onboarding/nothing-here', { token: 'agent' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('preflight from the allowed origin is answered without a token', async () => {
  const res = await call('/api/onboarding/jobs', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://app.example.test',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.ok(res.status === 200 || res.status === 204);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://app.example.test');
  assert.match(res.headers.get('access-control-allow-headers') || '', /authorization/i);
});

test('preflight from an unknown origin gets no Access-Control-Allow-Origin', async () => {
  const res = await call('/api/onboarding/jobs', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('malformed JSON gets 400 VALIDATION_FAILED, not a stack trace', async () => {
  const res = await call('/api/onboarding/jobs', {
    token: 'agent',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"docType":',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, 'VALIDATION_FAILED');
  assert.doesNotMatch(JSON.stringify(body), /at .*\.js|SyntaxError/);
});
