'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {createApp} = require('../src/app');

const bucket = ip => createHash('sha256').update(`login:${ip}`).digest('hex');
async function fixture(trustedProxyCidrs, run) {
  const buckets = [];
  const db = {query: async (_sql, params) => {
    buckets.push(params[0]);
    return {rows: [{hits: 1}]};
  }};
  const config = {trustedProxyCidrs, domain: 'https://identity.example.com',
    callback: 'https://app.example.com/auth/callback', clientId: 'web'};
  const verifier = {verify: async () => { throw new Error('No authenticated requests in this fixture'); }};
  const {app} = createApp({db, identity: {}, config, verifier});
  const server = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
  const login = async forwarded => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Forwarded-For': forwarded},
      body: JSON.stringify({state: 'a'.repeat(43), codeChallenge: 'b'.repeat(43)})
    });
    assert.equal(response.status, 200);
    await response.json();
  };
  try { await run(login, buckets); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('direct clients cannot change rate-limit identity using forwarding headers', async () => {
  await fixture([], async (login, buckets) => {
    await login('198.51.100.10');
    await login('198.51.100.20');
    assert.deepEqual(buckets, [bucket('127.0.0.1'), bucket('127.0.0.1')]);
  });
});

test('trusted proxy separates clients and ignores attacker-prepended addresses', async () => {
  await fixture(['127.0.0.1/32'], async (login, buckets) => {
    await login('198.51.100.10');
    await login('198.51.100.20');
    await login('203.0.113.123, 198.51.100.10');
    assert.deepEqual(buckets, [bucket('198.51.100.10'), bucket('198.51.100.20'), bucket('198.51.100.10')]);
  });
});
