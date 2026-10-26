'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
/**
 * POST /api/accounts/lookup, the ingestion Lambda's ownership check:
 *   - service tokens only: Agents, Admins and anonymous callers are refused before any data is read
 *   - one query for the distinct, lower-case IDs, answering { accounts: [{ accountId, clientId, accountStatus, currency }] }
 *   - Closed accounts and accounts of deactivated clients are returned like any other, unknown ones are left out
 *   - 1 to 100 different UUIDs: repeats are fine, anything else is 400 before the database is touched
 *   - it is a system check, so it writes no audit row
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { auth, serve } = require('./helpers');

const json = body => ({ body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const CLIENT_A = randomUUID();
const CLIENT_B = randomUUID();

function lookupDb(accounts = []) {
  const state = { queries: [] };
  state.db = {
    query: async (sql, params) => {
      state.queries.push({ sql, params });
      const wanted = new Set(params[0]);
      return { rows: accounts.filter(a => wanted.has(a.accountId)) };
    },
    withTransaction: async () => { throw new Error('A lookup writes nothing, so it needs no transaction'); }
  };
  return state;
}
const post = (call, body, token = 'service') => call('/api/accounts/lookup', token, 'POST', json(body));

test('a service gets the owner and status of each account, including Closed ones and those of deactivated clients', async t => {
  const active = { accountId: randomUUID(), clientId: CLIENT_A, accountStatus: 'Active', currency: 'SGD' };
  const closed = { accountId: randomUUID(), clientId: CLIENT_B, accountStatus: 'Closed', currency: 'USD' };
  const state = lookupDb([active, closed]); // the query does not look at the client's status at all
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await post(call, { accountIds: [active.accountId, closed.accountId] });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { accounts: [active, closed] });
  assert.equal(state.queries.length, 1, 'one query for the whole list');
  assert.doesNotMatch(state.queries[0].sql, /clients\.client\b/, 'accounts of deactivated clients are not filtered out');
  assert.match(state.queries[0].sql, /\bcurrency\b/, 'the account currency is selected, for transaction-service to show next to amounts');
});

test('unknown accounts are left out, and no match is an empty list with 200, not 404', async t => {
  const known = { accountId: randomUUID(), clientId: CLIENT_A, accountStatus: 'Active', currency: 'SGD' };
  const call = await serve(t, createApp({ ...auth, db: lookupDb([known]).db }));

  const some = await post(call, { accountIds: [known.accountId, randomUUID()] });
  assert.deepEqual(some.body, { accounts: [known] });
  const none = await post(call, { accountIds: [randomUUID()] });
  assert.equal(none.status, 200);
  assert.deepEqual(none.body, { accounts: [] });
});

test('repeated IDs are fine: they are looked up once, in lower case', async t => {
  const id = randomUUID();
  const state = lookupDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  const result = await post(call, { accountIds: [id, id.toUpperCase(), id] });
  assert.equal(result.status, 200);
  assert.deepEqual(state.queries[0].params, [[id]]);
});

test('100 different IDs are accepted, and the limit counts different IDs, not repeats', async t => {
  const ids = Array.from({ length: 100 }, () => randomUUID());
  const state = lookupDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));

  assert.equal((await post(call, { accountIds: ids })).status, 200);
  assert.equal((await post(call, { accountIds: [...ids, ...ids.slice(0, 20)] })).status, 200);
  assert.equal(state.queries[1].params[0].length, 100);
});

test('a bad request is 400 VALIDATION_FAILED before the database is touched', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses += 1; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const id = randomUUID();
  const bad = [
    ['an empty list', { accountIds: [] }],
    ['101 different IDs', { accountIds: Array.from({ length: 101 }, () => randomUUID()) }],
    ['a value that is not a UUID', { accountIds: [id, 'not-a-uuid'] }],
    ['a value that is not text', { accountIds: [id, 5] }],
    ['accountIds that is not a list', { accountIds: id }],
    ['no accountIds', {}],
    ['the old field name', { accounts: [id] }],
    ['an extra field', { accountIds: [id], clientId: CLIENT_A }],
    ['a list instead of an object', [id]]
  ];
  for (const [name, body] of bad) {
    const result = await post(call, body);
    assert.equal(result.status, 400, name);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED', name);
  }
  assert.equal((await call('/api/accounts/lookup', 'service', 'POST', { body: 'not json', headers: { 'Content-Type': 'text/plain' } })).status, 400);
  assert.equal(accesses, 0);
});

test('users and anonymous callers are refused before any data is read', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses += 1; throw new Error('Unexpected database access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected } }));
  const body = { accountIds: [randomUUID()] };

  assert.equal((await post(call, body, 'agentA')).status, 403);
  assert.equal((await post(call, body, 'admin')).status, 403);
  assert.equal((await post(call, body, null)).status, 401);
  assert.equal((await post(call, body, 'tampered')).status, 401);
  assert.equal(accesses, 0);
});

test('the lookup is the only account route a service may use, and it writes no audit row', async t => {
  const state = lookupDb();
  const call = await serve(t, createApp({ ...auth, db: state.db }));
  await post(call, { accountIds: [randomUUID()] });
  assert.ok(state.queries.every(q => !/audit_log/.test(q.sql)), 'no audit insert');
  assert.equal((await call(`/api/accounts/${randomUUID()}/close`, 'service', 'PUT', json({ reason: 'x' }))).status, 403);
});
