'use strict';

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shared = require('@crm/shared');
const { createApp } = require('../src/app');

const AGENT_ID = 'a0000000-0000-4000-8000-000000000001';
const ADMIN_ID = 'a0000000-0000-4000-8000-000000000099';
const UNKNOWN_AGENT_ID = '00000000-0000-4000-8000-000000000000';

const verifier = {
  verify: async (token) => {
    const map = {
      'admin': { sub: ADMIN_ID, iat: 9999999999, 'cognito:groups': ['Admin'] },
      'agent': { sub: AGENT_ID, iat: 9999999999, 'cognito:groups': ['Agent'] },
    };
    if (!map[token]) throw new Error('bad token');
    return map[token];
  },
};

const database = { ...shared };
const app = createApp({ database, authOptions: { verifier, checkActive: async () => true } });

let server, base, pool;

describe('GET /api/admin/interactions', () => {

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

function get(query = '', token = 'admin') {
  const qs = query ? `?${query}` : '';
  return fetch(`${base}/api/admin/interactions${qs}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

test('1. no filters — returns all 6 interactions ordered newest-first', async () => {
  const res = await get();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 6);
  assert.equal(body.items.length, 6);
  assert.equal(body.page, 1);
  assert.equal(body.pageSize, 20);
  // newest-first: e006 created 2026-10-05 is before e005 2026-10-02
  assert.ok(new Date(body.items[0].createdAt) >= new Date(body.items[1].createdAt));
});

test('2. agent token → 403', async () => {
  const res = await get('', 'agent');
  assert.equal(res.status, 403);
});

test('3. no token → 401', async () => {
  const res = await get('', null);
  assert.equal(res.status, 401);
});

test('4. filter by known agentId — returns all 6 (all seeded to same agent)', async () => {
  const res = await get(`agentId=${AGENT_ID}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 6);
  assert.ok(body.items.every(i => i.agentId === AGENT_ID));
});

test('5. filter by unknown agentId — returns empty list', async () => {
  const res = await get(`agentId=${UNKNOWN_AGENT_ID}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 0);
  assert.deepEqual(body.items, []);
});

test('6. filter by type=Complaint — returns 1 item', async () => {
  const res = await get('type=Complaint');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 1);
  assert.equal(body.items[0].type, 'Complaint');
});

test('7. filter by status=Resolved — returns 3 items', async () => {
  const res = await get('status=Resolved');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 3);
  assert.ok(body.items.every(i => i.outcome === 'Resolved'));
});

test('8. filter by complaintStatus=Investigating — returns 1 item', async () => {
  const res = await get('complaintStatus=Investigating');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 1);
  assert.equal(body.items[0].complaintStatus, 'Investigating');
});

test('9. combined filter type=Complaint&status=Escalated — returns 1 item', async () => {
  const res = await get('type=Complaint&status=Escalated');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totalItems, 1);
  assert.equal(body.items[0].type, 'Complaint');
  assert.equal(body.items[0].outcome, 'Escalated');
});

test('10. invalid type → 400 VALIDATION_FAILED', async () => {
  const res = await get('type=BadValue');
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, 'VALIDATION_FAILED'); 
});

test('11. invalid status → 400', async () => {
  const res = await get('status=BadValue');
  assert.equal(res.status, 400);
});

test('12. invalid complaintStatus → 400', async () => {
  const res = await get('complaintStatus=BadValue');
  assert.equal(res.status, 400);
});

test('13. pagination — pageSize=2 page=1 returns 2 items with totalItems=6', async () => {
  const res = await get('pageSize=2&page=1');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 2);
  assert.equal(body.totalItems, 6);
  assert.equal(body.pageSize, 2);
  assert.equal(body.page, 1);
});

test('14. audit row written for admin list read', async () => {
  await get(); // ensure at least one read
  const { rows } = await pool.query(
    `SELECT * FROM interactions.audit_log WHERE entity_id = 'admin-interactions' AND crud_action = 'Read'`,
  );
  assert.ok(rows.length >= 1);
});

});
