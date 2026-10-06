'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { requestId } = require('../tracing');
const { getContext } = require('../context');
const { health } = require('../health');
const { createReq, createRes } = require('./helpers');

test('reuses a valid incoming X-Request-Id and exposes it in context', () => {
  const req = createReq({ headers: { 'X-Request-Id': 'abc-123' } });
  const res = createRes();
  let seen;
  requestId()(req, res, () => { seen = getContext().requestId; });
  assert.equal(req.requestId, 'abc-123');
  assert.equal(res.headers['x-request-id'], 'abc-123');
  assert.equal(seen, 'abc-123');
});

test('replaces a missing or unsafe X-Request-Id with a UUID', () => {
  const req = createReq({ headers: { 'X-Request-Id': 'bad id\n<script>' } });
  requestId()(req, createRes(), () => {});
  assert.match(req.requestId, /^[0-9a-f-]{36}$/);
});

test('health returns 200 { status: ok }', () => {
  const res = createRes();
  health()(createReq(), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { status: 'ok' });
});
