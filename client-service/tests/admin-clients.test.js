'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');
const { fakeDb } = require('./fake-db');
const { storedClient } = require('./client-fixtures');

// The test admin token's sub is AGENT_A's UUID (see helpers.js); here it acts as the Admin.
const ADMIN_ID = AGENT_A;
const SUMMARY_KEYS = ['accountCount', 'assignedAgentId', 'clientId', 'createdAt', 'email', 'fullName',
  'phoneNumber', 'status', 'verificationStatus'];

// 25 clients across two agents, 5 of them Deactivated, newest first.
const table = Array.from({ length: 25 }, (_, i) => {
  const { clientId, fullName, assignedAgentId, email, phoneNumber, status, verificationStatus, createdAt } = storedClient({
    clientId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`,
    assignedAgentId: i % 2 ? AGENT_B : AGENT_A,
    status: i % 5 === 0 ? 'Deactivated' : 'Active',
    email: `client${i}@example.test`,
    createdAt: new Date(Date.UTC(2026, 0, 25 - i)).toISOString()
  });
  return { clientId, fullName, assignedAgentId, email, phoneNumber, status, verificationStatus, createdAt };
});

// Account counts for each of the client
const accountCounts = new Map(table.map((row, i) => [row.clientId, i % 4]));

// Applies the list query's own WHERE, LIMIT and OFFSET, so the test checks the SQL's filters.
function listDb() {
  return fakeDb((sql, params) => {
    if (!sql.includes('FROM clients.client')) throw new Error(`Unexpected query: ${sql}`);
    const param = name => params[Number(new RegExp(`${name} \\$(\\d+)`).exec(sql)?.[1]) - 1];
    let rows = table;
    if (/assigned_agent_id = \$/.test(sql)) rows = rows.filter(row => row.assignedAgentId === param('assigned_agent_id ='));
    if (/status = 'Active'/.test(sql)) rows = rows.filter(row => row.status === 'Active');
    if (/status = \$/.test(sql)) rows = rows.filter(row => row.status === param('status ='));
    if (/full_name ILIKE \$/.test(sql)) {
      // Turns the LIKE pattern back into a regex: \x is literal, % is any run, _ is one character.
      const source = param('full_name ILIKE').replace(/\\(.)|([%_])|([^\\%_]+)/g,
        (_, escaped, wildcard, text) => wildcard === '%' ? '.*' : wildcard === '_' ? '.'
          : (escaped ?? text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const like = new RegExp(`^${source}$`, 'i');
      rows = rows.filter(row => [row.fullName, row.clientId, row.email].some(value => like.test(value)));
    }

    if (/SELECT COUNT\(\*\) AS total\s+FROM clients\.client/.test(sql)) {
      return { rows: [{ total: String(rows.length) }] };
    }

    const limit = param('LIMIT');
    const offset = param('OFFSET');

    return {
      rows: rows.slice(offset, offset + limit).map(row => ({
        ...row,
        accountCount: accountCounts.get(row.clientId) ?? 0
      }))
};
  });
}

test('the admin list rejects missing tokens, Agents and service tokens', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const token of [null, 'tampered', 'disabled']) assert.equal((await call('/api/admin/clients', token)).status, 401);
  for (const token of ['agentA', 'service']) {
    const result = await call('/api/admin/clients', token);
    assert.equal(result.status, 403);
    assert.equal(result.body.error.code, 'FORBIDDEN');
  }
  assert.equal(accesses, 0);
});

test('Admins see every agent\'s clients, Deactivated included, with default paging and account fields', async t => {
  const state = listDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await call('/api/admin/clients', 'admin');
  assert.equal(result.status, 200);
  assert.equal(result.body.page, 1);
  assert.equal(result.body.pageSize, 20);
  assert.equal(result.body.totalItems, 25);
  assert.equal(result.body.items.length, 20);
  assert.ok(result.body.items.some(item => item.status === 'Deactivated'));
  assert.deepEqual(new Set(result.body.items.map(item => item.assignedAgentId)), new Set([AGENT_A, AGENT_B]));
  for (const item of result.body.items) assert.deepEqual(Object.keys(item).sort(), SUMMARY_KEYS);
  assert.deepEqual(state.audits, [{ crudAction: 'Read', entityId: 'clients:list', attributeName: null,
    beforeValue: null, afterValue: JSON.stringify({ page: 1, pageSize: 20 }), agentId: ADMIN_ID }]);
  assert.equal(result.body.items[0].accountCount, accountCounts.get(table[0].clientId));
});

test('paging uses the shared rules: page 2, a 100 cap, and invalid values rejected', async t => {
  const call = await serve(t, createApp({ ...auth, db: listDb().db }));
  const second = await call('/api/admin/clients?page=2', 'admin');
  assert.equal(second.body.items.length, 5);
  assert.equal(second.body.items[0].clientId, table[20].clientId);
  assert.equal((await call('/api/admin/clients?pageSize=100', 'admin')).body.items.length, 25);
  for (const query of ['pageSize=101', 'pageSize=0', 'page=0', 'page=x', 'agentId=someone', 'status=Pending',
    'status=active', 'status=', 'status=Active&status=Deactivated', 'assignedAgentId=someone',
    'assignedAgentId=', 'search=', 'search=%20%20', `search=${'x'.repeat(101)}`, 'search=a&search=b']) {
    const result = await call(`/api/admin/clients?${query}`, 'admin');
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
  }
});

test('the status filter applies to both the items and totalItems', async t => {
  const state = listDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const deactivated = await call('/api/admin/clients?status=Deactivated', 'admin');
  assert.equal(deactivated.body.totalItems, 5);
  assert.ok(deactivated.body.items.every(item => item.status === 'Deactivated'));
  const active = await call('/api/admin/clients?status=Active&pageSize=5', 'admin');
  assert.equal(active.body.totalItems, 20);
  assert.equal(active.body.items.length, 5);
  assert.ok(active.body.items.every(item => item.status === 'Active'));
  assert.equal(JSON.parse(state.audits.at(-1).afterValue).status, 'Active');
});

test('Admins can filter by assigned agent, across statuses, combined with status', async t => {
  const state = listDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await call(`/api/admin/clients?assignedAgentId=${AGENT_B.toUpperCase()}&pageSize=100`, 'admin');
  assert.equal(result.status, 200);
  const agentB = table.filter(row => row.assignedAgentId === AGENT_B);
  assert.equal(result.body.totalItems, agentB.length);
  assert.ok(result.body.items.every(item => item.assignedAgentId === AGENT_B));
  assert.ok(result.body.items.some(item => item.status === 'Deactivated'), 'not limited to Active');
  assert.equal(JSON.parse(state.audits.at(-1).afterValue).assignedAgentId, AGENT_B);
  const both = await call(`/api/admin/clients?assignedAgentId=${AGENT_B}&status=Deactivated`, 'admin');
  assert.equal(both.body.totalItems, agentB.filter(row => row.status === 'Deactivated').length);
});

test('Admins can search every page by name, client ID or email, and the term is not audited', async t => {
  const state = listDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const byEmail = await call('/api/admin/clients?search=CLIENT21%40', 'admin');
  assert.deepEqual(byEmail.body.items.map(item => item.clientId), [table[21].clientId]);
  assert.equal(byEmail.body.totalItems, 1);
  const byId = await call(`/api/admin/clients?search=${table[3].clientId.slice(-4)}`, 'admin');
  assert.deepEqual(byId.body.items.map(item => item.clientId), [table[3].clientId]);
  const byName = await call(`/api/admin/clients?search=${encodeURIComponent(` ${table[0].fullName.slice(1, 5)} `)}`, 'admin');
  assert.equal(byName.body.totalItems, table.filter(row => row.fullName.toLowerCase().includes(table[0].fullName.slice(1, 5).toLowerCase())).length);
  // LIKE wildcards are matched literally.
  assert.equal((await call('/api/admin/clients?search=%25', 'admin')).body.totalItems, 0);
  assert.equal((await call('/api/admin/clients?search=client_1', 'admin')).body.totalItems, 0);
  const audit = JSON.parse(state.audits.at(-1).afterValue);
  assert.equal(audit.search, true);
  assert.ok(!JSON.stringify(state.audits).includes('client21'), 'search text is not audited');
});

test('the agent list is unchanged: own Active clients only', async t => {
  const call = await serve(t, createApp({ ...auth, db: listDb().db }));
  const result = await call('/api/clients?pageSize=100');
  assert.equal(result.body.totalItems, table.filter(row => row.assignedAgentId === AGENT_A && row.status === 'Active').length);
  assert.ok(result.body.items.every(item => item.assignedAgentId === AGENT_A && item.status === 'Active'));
  assert.equal((await call('/api/clients?status=Deactivated')).status, 400);
});

test('Admins can open any client\'s profile, audited as their own read', async t => {
  const other = storedClient({ assignedAgentId: AGENT_B, status: 'Deactivated', deactivationReason: 'Moved' });
  const state = fakeDb((sql, params) => {
    assert.doesNotMatch(sql, /assigned_agent_id = \$2/);
    return { rows: params[0] === other.clientId ? [other] : [] };
  });
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  const result = await call(`/api/clients/${other.clientId}`, 'admin');
  assert.equal(result.status, 200);
  assert.equal(result.body.deactivationReason, 'Moved');
  assert.deepEqual(state.audits.map(audit => [audit.crudAction, audit.entityId, audit.agentId]), [['Read', other.clientId, ADMIN_ID]]);
  assert.equal((await call('/api/clients/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'admin')).status, 404);
});
