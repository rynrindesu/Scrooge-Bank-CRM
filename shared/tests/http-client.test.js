'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { callService } = require('../http-client');
const { AppError } = require('../errors');
const { runWithContext } = require('../context');

function response(status, body) {
  return { status, ok: status < 300, headers: new Map(), text: async () => (body === undefined ? '' : JSON.stringify(body)) };
}

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  fn.calls = calls;
  return fn;
}

test('GET retries on 503 then succeeds, forwarding X-Request-Id', async () => {
  const f = fakeFetch([response(503), response(200, { ok: true })]);
  const out = await runWithContext({ requestId: 'rid-1' }, () => callService('http://svc/api/x', { auth: false, fetchImpl: f }));
  assert.equal(out.status, 200);
  assert.deepEqual(out.data, { ok: true });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].init.headers['X-Request-Id'], 'rid-1');
});

test('POST without an idempotency key is not retried (STD-S2S-04)', async () => {
  const f = fakeFetch([response(503), response(200, {})]);
  await assert.rejects(() => callService('http://svc/api/x', { method: 'POST', body: {}, auth: false, fetchImpl: f }), (e) => e.code === 'DEPENDENCY_UNAVAILABLE');
  assert.equal(f.calls.length, 1);
});

test('POST with an idempotency key is retried and sends the header', async () => {
  const f = fakeFetch([new Error('ECONNRESET'), response(201, { id: 1 })]);
  const out = await callService('http://svc/api/x', { method: 'POST', body: {}, idempotencyKey: 'k-1', auth: false, fetchImpl: f });
  assert.equal(out.status, 201);
  assert.equal(f.calls[1].init.headers['Idempotency-Key'], 'k-1');
});

test('upstream standard errors are passed through', async () => {
  const f = fakeFetch([response(409, { error: { code: 'DUPLICATE', message: 'A client with this email already exists' } })]);
  await assert.rejects(
    () => callService('http://svc/api/clients', { method: 'POST', body: {}, auth: false, fetchImpl: f }),
    (e) => e instanceof AppError && e.code === 'DUPLICATE' && /email/.test(e.message),
  );
});

test('gives up with DEPENDENCY_UNAVAILABLE after retries (STD-S2S-05)', async () => {
  const f = fakeFetch([response(503), response(503), response(503), response(503)]);
  await assert.rejects(() => callService('http://svc/api/x', { auth: false, fetchImpl: f }), (e) => e.code === 'DEPENDENCY_UNAVAILABLE');
  assert.equal(f.calls.length, 4);
});
