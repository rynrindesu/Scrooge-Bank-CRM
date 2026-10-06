'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { idempotency } = require('../idempotency');
const { AppError } = require('../errors');
const { createReq, createRes, run } = require('./helpers');

// Minimal in-memory stand-in for the idempotency_key table.
function fakePool() {
  const rows = new Map();
  return {
    rows,
    query: async (text, params) => {
      const [key] = params;
      if (text.startsWith('DELETE') && text.includes('created_at')) return { rowCount: 0, rows: [] };
      if (text.startsWith('DELETE')) { rows.delete(key); return { rowCount: 1, rows: [] }; }
      if (text.startsWith('INSERT')) {
        if (rows.has(key)) return { rowCount: 0, rows: [] };
        rows.set(key, { request_hash: params[1], status: 'in_progress' });
        return { rowCount: 1, rows: [{ key_value: key }] };
      }
      if (text.startsWith('SELECT')) return { rowCount: rows.has(key) ? 1 : 0, rows: rows.has(key) ? [rows.get(key)] : [] };
      if (text.startsWith('UPDATE')) {
        Object.assign(rows.get(key), { status: 'completed', response_status: params[1], response_body: JSON.parse(params[2]) });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  };
}

const KEY = '3f2b8c1e-9a4d-4c2e-8b7a-1d2e3f4a5b6c';
const tick = () => new Promise((r) => setImmediate(r));

function request(body, key = KEY) {
  const req = createReq({ method: 'POST', path: '/api/clients', headers: key ? { 'Idempotency-Key': key } : {}, body });
  req.user = { userId: 'agent-1' };
  return req;
}

test('missing key → VALIDATION_FAILED', async () => {
  const pool = fakePool();
  const r = await run(idempotency({ getPool: async () => pool }), request({}, null), createRes());
  assert.equal(r.err.code, 'VALIDATION_FAILED');
});

test('first request runs; repeat with the same body replays the stored response', async () => {
  const pool = fakePool();
  const mw = idempotency({ getPool: async () => pool });

  const res1 = createRes();
  const r1 = await run(mw, request({ email: 'a@b.com' }), res1);
  assert.equal(r1.nextCalled, true);
  res1.status(201).json({ clientId: 'c1' }); // the handler responds
  await tick();

  const res2 = createRes();
  await run(mw, request({ email: 'a@b.com' }), res2);
  assert.equal(res2.statusCode, 201);
  assert.deepEqual(res2.body, { clientId: 'c1' });
  assert.equal(res2.headers['idempotent-replayed'], 'true');
});

test('same key with a different body → IDEMPOTENCY_CONFLICT', async () => {
  const pool = fakePool();
  const mw = idempotency({ getPool: async () => pool });
  const res1 = createRes();
  await run(mw, request({ email: 'a@b.com' }), res1);
  res1.status(201).json({ clientId: 'c1' });
  await tick();

  const r2 = await run(mw, request({ email: 'other@b.com' }), createRes());
  assert.ok(r2.err instanceof AppError);
  assert.equal(r2.err.code, 'IDEMPOTENCY_CONFLICT');
});

test('a 5xx response frees the key so the client can retry', async () => {
  const pool = fakePool();
  const mw = idempotency({ getPool: async () => pool });
  const res1 = createRes();
  await run(mw, request({ email: 'a@b.com' }), res1);
  res1.status(503).json({ error: { code: 'DEPENDENCY_UNAVAILABLE' } });
  await tick();
  assert.equal(pool.rows.size, 0);
});
