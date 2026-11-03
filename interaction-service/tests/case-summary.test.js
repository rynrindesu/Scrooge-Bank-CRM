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
let sqsCommands = [];

const database = {
  ...shared,
  callService: (url, opts) => callServiceImpl(url, opts),
  getSQSClient: () => ({
    send: async (cmd) => {
      sqsCommands.push(cmd.input);
      sqsSent.push(JSON.parse(cmd.input.MessageBody));
    },
  }),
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
  const seed = fs.readFileSync(path.join(__dirname, 'fixtures/seed.sql'), 'utf8');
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
  await pool.query('TRUNCATE client_insight, task, interaction, client_goal, idempotency_key RESTART IDENTITY CASCADE');
  await shared.closePool();
});

function get(clientId, token = 'agent') {
  return fetch(`${base}/api/clients/${clientId}/case-summary`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function readAuditCount(clientId) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n
     FROM interactions.audit_log
     WHERE entity_id = $1 AND crud_action = 'Read'`,
    [clientId],
  );
  return rows[0].n;
}

async function latestReadAudit(clientId) {
  const { rows } = await pool.query(
    `SELECT entity_id, agent_id, after_value
     FROM interactions.audit_log
     WHERE entity_id = $1 AND crud_action = 'Read'
     ORDER BY date_time DESC
     LIMIT 1`,
    [clientId],
  );
  return rows[0];
}

it('1. 200 with cached insight when a fresh row exists', async () => {
  sqsSent = [];
  sqsCommands = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });
  const auditsBefore = await readAuditCount(ALICE_ID);
  const res = await get(ALICE_ID);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.insightId, INSIGHT_ID);
  assert.equal(body.clientId, ALICE_ID);
  assert.equal(body.modelVersion, 'amazon.nova-pro-v1:0');
  assert.ok(body.summary.length > 0);
  assert.equal(sqsSent.length, 0, 'must not queue when cache is fresh');
  assert.equal(await readAuditCount(ALICE_ID), auditsBefore + 1);
  const audit = await latestReadAudit(ALICE_ID);
  assert.equal(audit.entity_id, ALICE_ID);
  assert.equal(audit.agent_id, AGENT_ID);
  assert.deepEqual(JSON.parse(audit.after_value), { resource: 'case_summary', result: 'cache_hit' });
  assert.ok(!audit.after_value.includes(body.summary), 'summary text must not be copied into the audit log');
});

it('2. 202 and SQS message when no fresh row exists', async () => {
  sqsSent = [];
  sqsCommands = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });
  const auditsBefore = await readAuditCount(EMPTY_ID);
  const res = await get(EMPTY_ID);
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { status: 'queued' });
  assert.equal(sqsSent.length, 1);
  assert.equal(sqsSent[0].clientId, EMPTY_ID);
  assert.match(sqsSent[0].insightId, /^[0-9a-f-]{36}$/);
  assert.equal(sqsCommands[0].MessageGroupId, EMPTY_ID);
  assert.equal(sqsCommands[0].MessageDeduplicationId, sqsSent[0].insightId);
  const { rows: [queued] } = await pool.query('SELECT status FROM client_insight WHERE insight_id = $1', [sqsSent[0].insightId]);
  assert.equal(queued.status, 'Queued');
  assert.equal(await readAuditCount(EMPTY_ID), auditsBefore + 1);
  const audit = await latestReadAudit(EMPTY_ID);
  assert.equal(audit.entity_id, EMPTY_ID);
  assert.equal(audit.agent_id, AGENT_ID);
  assert.deepEqual(JSON.parse(audit.after_value), { resource: 'case_summary', result: 'queued' });
});

it('3. repeated requests while a job is Queued return 202 and send nothing more', async () => {
  sqsSent = [];
  sqsCommands = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });

  const first = await get(EMPTY_ID);
  const second = await get(EMPTY_ID);

  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  assert.equal(sqsCommands.length, 0, 'test 2 already queued this client');
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM client_insight WHERE client_id = $1 AND status = 'Queued'", [EMPTY_ID]);
  assert.equal(rows[0].n, 1);
});

it('3b. a Failed request is returned as failed, and retry=true queues a new one', async () => {
  sqsSent = [];
  sqsCommands = [];
  callServiceImpl = async (url) => ({ data: profileMap[url.split('/api/clients/')[1]] });
  await pool.query("UPDATE client_insight SET status = 'Failed', failure_reason = 'test' WHERE client_id = $1 AND status = 'Queued'", [EMPTY_ID]);

  const failed = await get(EMPTY_ID);
  assert.equal(failed.status, 200);
  assert.equal((await failed.json()).status, 'failed');
  assert.equal(sqsCommands.length, 0);

  const retried = await fetch(`${base}/api/clients/${EMPTY_ID}/case-summary?retry=true`, { headers: { Authorization: 'Bearer agent' } });
  assert.equal(retried.status, 202);
  assert.equal(sqsCommands.length, 1);
});

it('4. Admin bypasses the agent assignment check', async () => {
  callServiceImpl = async () => ({ data: profileMap[ALICE_ID] });
  const res = await get(ALICE_ID, 'admin');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).insightId, INSIGHT_ID);
});

it('5. FORBIDDEN when Agent is not assigned to the client', async () => {
  callServiceImpl = async () => ({ data: profileMap[ALICE_ID] });
  const auditsBefore = await readAuditCount(ALICE_ID);
  const res = await get(ALICE_ID, 'other-agent');
  assert.equal(res.status, 403);
  assert.equal(await readAuditCount(ALICE_ID), auditsBefore);
});

it('6. client-service error propagates without queuing', async () => {
  sqsSent = [];
  sqsCommands = [];
  callServiceImpl = async () => { throw new AppError('DEPENDENCY_UNAVAILABLE', 'client-service down'); };
  const auditsBefore = await readAuditCount(ALICE_ID);
  const res = await get(ALICE_ID);
  assert.equal(res.status, 503);
  assert.equal(sqsSent.length, 0);
  assert.equal(await readAuditCount(ALICE_ID), auditsBefore);
});

}); // describe GET /api/clients/:clientId/case-summary
