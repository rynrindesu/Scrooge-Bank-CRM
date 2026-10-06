'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cors } = require('../cors');
const { createReq, createRes, run } = require('./helpers');

const mw = cors({ origins: ['https://app.example.com', 'http://localhost:5173'] });

test('preflight from an allowed origin returns 200 with CORS headers, no token needed (STD-CORS-01/02)', async () => {
  const req = createReq({ method: 'OPTIONS', headers: { Origin: 'https://app.example.com', 'Access-Control-Request-Method': 'POST' } });
  const res = createRes();
  const result = await run(mw, req, res);
  assert.equal(result, undefined); // responded, did not call next()
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['access-control-allow-origin'], 'https://app.example.com');
  assert.match(res.headers['access-control-allow-headers'], /Authorization/);
});

test('preflight from an unknown origin gets no allow-origin header (STD-CORS-03)', async () => {
  const req = createReq({ method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' } });
  const res = createRes();
  await run(mw, req, res);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

test('normal request from an allowed origin continues with the header set', async () => {
  const req = createReq({ method: 'GET', headers: { Origin: 'http://localhost:5173' } });
  const res = createRes();
  const result = await run(mw, req, res);
  assert.equal(result.nextCalled, true);
  assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.equal(res.headers.vary, 'Origin');
});

test('plain OPTIONS without a preflight header is passed on', async () => {
  const res = createRes();
  const result = await run(mw, createReq({ method: 'OPTIONS' }), res);
  assert.equal(result.nextCalled, true);
});
