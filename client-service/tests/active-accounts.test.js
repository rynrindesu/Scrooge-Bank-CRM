'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';

/**
 * GET /api/clients/active-accounts (Feature 4): the churn-scoring Lambda's page of Active clients.
 *   - service tokens only; Agents and Admins get 403 before any data is touched
 *   - Active clients only, each with its Active account IDs (a closed account is never listed)
 *   - a client with no Active accounts comes back with accountIds: [] (scored as Unscored)
 *   - ?clientId= narrows to one client, for single-client recalculation
 *   - the route is matched before /:clientId, and the read is audited under the service's client id
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { auth, serve, AGENT_A } = require('./helpers');
const { fakeDb } = require('./fake-db');

const SERVICE_ID = 'test-internal';

function rowsFor(clients) {
  return (sql, params) => {
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: String(clients.length) }] };
    if (/array_agg/.test(sql)) {
      const [limit, offset] = params.slice(-2);
      const matching = params.length === 3 ? clients.filter(c => c.clientId === params[0]) : clients;
      return { rows: matching.slice(offset, offset + limit) };
    }
    return { rows: [] };
  };
}

test('a service gets Active clients with their Active account IDs, paged and audited', async t => {
  const clients = [
    { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [randomUUID(), randomUUID()] },
    { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [] }
  ];
  const state = fakeDb(rowsFor(clients));
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await call('/api/clients/active-accounts?page=1&pageSize=100', 'service');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { items: clients, page: 1, pageSize: 100, totalItems: 2 });

  const list = state.queries.find(q => /array_agg/.test(q.sql));
  assert.match(list.sql, /c\.status = 'Active'/, 'Deactivated clients are never scored');
  assert.match(list.sql, /a\.status = 'Active'/, 'closed accounts are never pooled');
  assert.match(list.sql, /LEFT JOIN clients\.account/, 'a client with no active accounts is still listed');
  assert.deepEqual(list.params, [100, 0]);
  assert.equal(state.audits.length, 1);
  const [audit] = state.audits;
  assert.equal(audit.crudAction, 'Read');
  assert.equal(audit.entityId, 'clients:active-accounts');
  assert.equal(audit.agentId, SERVICE_ID);
});

test('each client comes with when its newest Active account opened, as a UTC timestamp', async t => {
  const opened = '2026-10-20T01:02:03.000Z';
  const clients = [
    { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [randomUUID()], newestAccountOpenedAt: new Date(opened) },
    { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [], newestAccountOpenedAt: null }
  ];
  const state = fakeDb(rowsFor(clients));
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await call('/api/clients/active-accounts?page=1&pageSize=100', 'service');
  assert.equal(result.status, 200);
  assert.equal(result.body.items[0].newestAccountOpenedAt, opened);
  assert.equal(result.body.items[1].newestAccountOpenedAt, null);
  const list = state.queries.find(q => /array_agg/.test(q.sql));
  assert.match(list.sql, /MAX\(a\.opened_at\) AS "newestAccountOpenedAt"/);
});

test('?clientId= returns just that client, audited under its id', async t => {
  const target = { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [randomUUID()] };
  const state = fakeDb(rowsFor([target, { clientId: randomUUID(), assignedAgentId: AGENT_A, accountIds: [] }]));
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await call(`/api/clients/active-accounts?clientId=${target.clientId.toUpperCase()}`, 'service');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.items, [target]);
  assert.equal(result.body.pageSize, 20);
  const list = state.queries.find(q => /array_agg/.test(q.sql));
  assert.equal(list.params[0], target.clientId, 'the id is lowercased before the query');
  assert.equal(state.audits[0].entityId, target.clientId);
});

test('bad paging or clientId is 400 before the database is touched', async t => {
  const unexpected = async () => { throw new Error('The database must not be used'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const query of ['pageSize=101', 'page=0', 'clientId=nope', 'riskLevel=High']) {
    const result = await call(`/api/clients/active-accounts?${query}`, 'service');
    assert.equal(result.status, 400, query);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
  }
});

test('Agents and Admins are refused, and the path is never read as a client id', async t => {
  const unexpected = async () => { throw new Error('The database must not be used'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  for (const token of ['agentA', 'admin']) {
    const result = await call('/api/clients/active-accounts', token);
    assert.equal(result.status, 403, token);
    assert.equal(result.body.error.code, 'FORBIDDEN');
  }
  assert.equal((await call('/api/clients/active-accounts', null)).status, 401);
});
