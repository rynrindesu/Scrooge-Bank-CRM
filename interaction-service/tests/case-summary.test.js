'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shared = require('@crm/shared');
const { AppError } = shared;
const { createApp } = require('../src/app');

const ALICE_ID       = 'c0000000-0000-4000-8000-000000000001';
const EMPTY_ID       = 'c0000000-0000-4000-8000-000000000099'; // not in seed
const AGENT_ID       = 'a0000000-0000-4000-8000-000000000001';
const OTHER_AGENT_ID = 'a0000000-0000-4000-8000-000000000002';
const INSIGHT_ID     = 'd0000000-0000-4000-8000-000000000001'; // seeded for Alice

const profileMap = {
  [ALICE_ID]: { clientId: ALICE_ID, fullName: 'Alice Ang',     assignedAgentId: AGENT_ID, status: 'Active' },
  [EMPTY_ID]: { clientId: EMPTY_ID, fullName: 'Empty Client',  assignedAgentId: AGENT_ID, status: 'Active' },
};

// Mutable — swapped per test to simulate different client-service responses
let callServiceImpl = async (url) => {
  const id = url.split('/api/clients/')[1];
  return { data: profileMap[id] };
};

// Captured SQS sends — reset before tests that check it
let sqsSent = [];

const database = {
  ...shared,
  callService: (url, opts) => callServiceImpl(url, opts),
  getSQSClient: () => ({ send: async (cmd) => { sqsSent.push(JSON.parse(cmd.input.MessageBody)); } }),
};

const verifier = {
  verify: async (token) => {
    const map = {
      'agent':       { sub: AGENT_ID,       iat: 9999999999, 'cognito:groups': ['Agent'] },
      'other-agent': { sub: OTHER_AGENT_ID, iat: 9999999999, 'cognito:groups': ['Agent'] },
      'admin':       { sub: 'a0000000-0000-4000-8000-000000000099', iat: 9999999999, 'cognito:groups': ['Admin'] },
    };
    if (!map[token]) throw new Error('bad token');
    return map[token];
  },
};

const app = createApp({ database, authOptions: { verifier, checkActive: async () => true } });

let server, base, pool;

describe('GET /api/clients/:clientId/case-summary', () => {

before(async () => {
  pool = await shared.getPool();
  await pool.query('TRUNCATE client_insight, task, interaction, client_goal, idempotency_key RESTART IDENTITY CASCADE');
  const seed = fs.readFileSync(path.join(__dirname, 'snapshot/seed.sql'), 'utf8');
  for (const stmt of seed.split(';').map(s => s.trim()).filter(Boolean)) {
    await pool.query(stmt);
  }
  server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', err => (err ? reject(err) : resolve(s)));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await shared.closePool();
});

function get(clientId, token = 'agent') {
  return fetch(`${base}/api/clients/${clientId}/case-summary`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

it('1. 200 with cached insight when a fresh row exists', async () => {
  sqsSent = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });
  const res = await get(ALICE_ID);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.insightId, INSIGHT_ID);
  assert.equal(body.clientId, ALICE_ID);
  assert.equal(body.modelVersion, 'amazon.nova-pro-v1:0');
  assert.ok(body.summary.length > 0);
  assert.equal(sqsSent.length, 0, 'must not queue when cache is fresh');
});

it('2. 202 and SQS message when no fresh row exists', async () => {
  sqsSent = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });
  const res = await get(EMPTY_ID);
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { status: 'queued' });
  assert.equal(sqsSent.length, 1);
  assert.equal(sqsSent[0].clientId, EMPTY_ID);
});

it('3. Admin bypasses the agent assignment check', async () => {
  callServiceImpl = async () => ({ data: profileMap[ALICE_ID] });
  const res = await get(ALICE_ID, 'admin');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).insightId, INSIGHT_ID);
});

it('4. FORBIDDEN when Agent is not assigned to the client', async () => {
  callServiceImpl = async () => ({ data: profileMap[ALICE_ID] });
  const res = await get(ALICE_ID, 'other-agent');
  assert.equal(res.status, 403);
});

it('5. client-service error propagates without queuing', async () => {
  sqsSent = [];
  callServiceImpl = async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'client-service down'); };
  const res = await get(ALICE_ID);
  assert.equal(res.status, 503);
  assert.equal(sqsSent.length, 0);
});

}); // describe GET /api/clients/:clientId/case-summary
