'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
process.env.TRANSACTION_SERVICE_URL = 'http://transactions.test';
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');
const { fakeDb } = require('./fake-db');
const { CLIENT_ID } = require('./client-fixtures');

const ACCOUNT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_ACCOUNT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AS_OF = '2026-10-16T15:59:59Z';
const json = { 'Content-Type': 'application/json' };
const closePath = `/api/accounts/${ACCOUNT_ID}/close`;

function account(overrides = {}) {
  return { accountId: ACCOUNT_ID, clientId: CLIENT_ID, type: 'Savings', currency: 'SGD', branchId: 'BR-012',
    status: 'Active', openedAt: '2026-01-01T00:00:00.000Z', initialDeposit: '100.10', closureReason: null, ...overrides };
}

// Account and client rows as PostgreSQL would answer the service's queries.
function bank({ accounts = [account()], agentId = AGENT_A } = {}) {
  return fakeDb((sql, params) => {
    if (sql.startsWith('SET LOCAL')) return { rows: [] };
    if (sql.startsWith('SELECT client_id FROM clients.account')) {
      const row = accounts.find(item => item.accountId === params[0]);
      return { rows: row ? [{ client_id: row.clientId }] : [] };
    }
    if (sql.startsWith('SELECT client_id FROM clients.client')) {
      // An Admin's read checks only that the client exists.
      return { rows: params[0] === CLIENT_ID ? [{ client_id: CLIENT_ID }] : [], rowCount: params[0] === CLIENT_ID ? 1 : 0 };
    }
    if (sql.includes('FROM clients.client') && sql.includes('FOR SHARE')) {
      return { rows: params[0] === CLIENT_ID && params[1] === agentId ? [{ status: 'Active', verification_status: 'Verified' }] : [] };
    }
    if (sql.includes('FROM clients.account') && sql.includes('FOR UPDATE')) {
      return { rows: accounts.filter(item => item.accountId === params[0]).map(item => ({ ...item })) };
    }
    if (sql.startsWith('UPDATE clients.account')) {
      const index = accounts.findIndex(item => item.accountId === params[0]);
      // The fake commits immediately; a rollback is checked through state.committed.
      return { rows: [{ ...accounts[index], status: 'Closed', closureReason: params[1] }] };
    }
    if (sql.includes('FROM clients.account') && sql.includes('WHERE client_id=$1')) {
      return { rows: accounts.filter(item => item.clientId === params[0]) };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
}

// A transaction-service stand-in: summaries by account ID, or a thrown outage.
function transactions(summaries = {}, { down = false } = {}) {
  const calls = [];
  const callService = async (url, options) => {
    calls.push({ url, options });
    if (down) throw new shared.AppError('DEPENDENCY_UNAVAILABLE');
    const items = options.body.accountIds.filter(id => summaries[id])
      .map(id => ({ accountId: id, pendingCount: 0, lastTransactionDate: null, ...summaries[id] }));
    return { status: 200, data: { items, asOf: AS_OF } };
  };
  return { calls, callService };
}

async function setup(t, { accounts, agentId, summaries, down } = {}) {
  const state = bank({ accounts, agentId });
  const service = transactions(summaries, { down });
  const call = await serve(t, createApp({ ...auth, db: state.db, callService: service.callService }));
  const close = (body = { reason: 'Client request' }, token = 'agentA', path = closePath, headers = json) =>
    call(path, token, 'PUT', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });
  return { state, service, call, close };
}

const updated = state => state.queries.some(query => query.sql.startsWith('UPDATE clients.account'));

test('a balance of exactly 0.00 closes the account and audits status and reason with the client', async t => {
  const { state, service, close } = await setup(t, { summaries: { [ACCOUNT_ID]: { netFlow: '-100.10' } } });
  const result = await close({ reason: '  Client request  ' });
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'Closed');
  assert.equal(result.body.closureReason, 'Client request');
  assert.equal(result.body.balance, '0.00');
  assert.equal(result.body.balanceAsOf, AS_OF);
  assert.equal(service.calls.length, 1);
  assert.deepEqual(service.calls[0].options.body, { accountIds: [ACCOUNT_ID] });
  assert.equal(state.committed, 1);
  assert.deepEqual(state.audits, [
    { crudAction: 'Update', entityId: ACCOUNT_ID, attributeName: 'accountStatus', agentId: AGENT_A,
      beforeValue: JSON.stringify({ entityType: 'Account', clientId: CLIENT_ID, value: 'Active' }),
      afterValue: JSON.stringify({ entityType: 'Account', clientId: CLIENT_ID, value: 'Closed' }) },
    { crudAction: 'Update', entityId: ACCOUNT_ID, attributeName: 'closureReason', agentId: AGENT_A,
      beforeValue: JSON.stringify({ entityType: 'Account', clientId: CLIENT_ID, value: null }),
      afterValue: JSON.stringify({ entityType: 'Account', clientId: CLIENT_ID, value: 'Client request' }) }
  ]);
});

test('an account with no transactions and a 0.00 deposit closes', async t => {
  const { state, close } = await setup(t, { accounts: [account({ initialDeposit: '0.00' })] });
  assert.equal((await close()).status, 200);
  assert.ok(updated(state));
});

test('a non-zero balance returns 409 and leaves the account unchanged', async t => {
  for (const netFlow of ['0.00', '-100.09', '-100.11']) {
    const { state, close } = await setup(t, { summaries: { [ACCOUNT_ID]: { netFlow } } });
    const result = await close();
    assert.equal(result.status, 409, netFlow);
    assert.equal(result.body.error.code, 'INVALID_STATE');
    assert.equal(result.body.error.message, 'The account balance must be zero before it can be closed.');
    assert.ok(!updated(state));
    assert.equal(state.committed, 0);
    assert.equal(state.audits.length, 0);
  }
});

test('pending transactions return 409 even at a zero balance', async t => {
  const { state, close } = await setup(t, { summaries: { [ACCOUNT_ID]: { netFlow: '-100.10', pendingCount: 1 } } });
  const result = await close();
  assert.equal(result.status, 409);
  assert.equal(result.body.error.message, 'The account has pending transactions.');
  assert.ok(!updated(state));
});

test('transaction-service down returns 503 and the account stays open', async t => {
  const { state, close } = await setup(t, { down: true });
  const result = await close();
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'DEPENDENCY_UNAVAILABLE');
  assert.ok(!updated(state));
  assert.equal(state.committed, 0);
  assert.equal(state.audits.length, 0);
});

test('an already closed account returns 409 without checking the balance', async t => {
  const { service, close } = await setup(t, { accounts: [account({ status: 'Closed', closureReason: 'Earlier' })] });
  const result = await close();
  assert.equal(result.status, 409);
  assert.equal(result.body.error.message, 'This account is already closed.');
  assert.equal(service.calls.length, 0);
});

test('another agent\'s account and a missing account both return 404', async t => {
  const { service, close } = await setup(t, { agentId: AGENT_B });
  assert.equal((await close()).status, 404);
  const missing = await close(undefined, 'agentA', `/api/accounts/${OTHER_ACCOUNT}/close`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.message, 'Account not found');
  assert.equal(service.calls.length, 0);
});

test('close rejects missing tokens, non-Agents and invalid input before touching data', async t => {
  let accesses = 0;
  const unexpected = async () => { accesses++; throw new Error('Unexpected access'); };
  const call = await serve(t, createApp({ ...auth, db: { query: unexpected, withTransaction: unexpected }, callService: unexpected }));
  const close = (body, token = 'agentA', path = closePath, headers = json) =>
    call(path, token, 'PUT', { body: typeof body === 'string' ? body : JSON.stringify(body), headers });
  for (const token of [null, 'tampered', 'disabled']) assert.equal((await close({ reason: 'x' }, token)).status, 401);
  for (const token of ['admin', 'service']) assert.equal((await close({ reason: 'x' }, token)).status, 403);
  for (const body of [{}, { reason: ' ' }, { reason: 'x'.repeat(501) }, { reason: 'x', balance: '0.00' }]) {
    const result = await close(body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
  }
  const badId = await close({ reason: 'x' }, 'agentA', '/api/accounts/not-a-uuid/close');
  assert.equal(badId.body.error.message, 'accountId must be a UUID');
  assert.equal((await close({ reason: 'x' }, 'agentA', `${closePath}?force=1`)).status, 400);
  assert.equal((await close('reason=x', 'agentA', closePath, { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal(accesses, 0);
});

test('the account list adds each balance in one call, and nulls when transaction-service is down', async t => {
  const accounts = [account(), account({ accountId: OTHER_ACCOUNT, currency: 'USD', initialDeposit: '0.00' })];
  const up = await setup(t, { accounts, summaries: { [ACCOUNT_ID]: { netFlow: '84110.45' } } });
  const listed = await up.call(`/api/clients/${CLIENT_ID}/accounts`);
  assert.equal(listed.status, 200);
  assert.equal(up.service.calls.length, 1);
  assert.deepEqual(up.service.calls[0].options.body, { accountIds: [ACCOUNT_ID, OTHER_ACCOUNT] });
  assert.deepEqual(listed.body.items.map(item => [item.accountId, item.currency, item.balance, item.balanceAsOf]), [
    [ACCOUNT_ID, 'SGD', '84210.55', AS_OF], [OTHER_ACCOUNT, 'USD', '0.00', AS_OF]
  ]);
  assert.deepEqual(Object.keys(listed.body.items[0]).sort(), ['accountId', 'balance', 'balanceAsOf', 'branchId',
    'clientId', 'closureReason', 'currency', 'initialDeposit', 'openedAt', 'status', 'type']);

  const down = await setup(t, { accounts, down: true });
  const degraded = await down.call(`/api/clients/${CLIENT_ID}/accounts`);
  assert.equal(degraded.status, 200);
  assert.deepEqual(degraded.body.items.map(item => [item.accountId, item.balance, item.balanceAsOf]), [
    [ACCOUNT_ID, null, null], [OTHER_ACCOUNT, null, null]
  ]);
  assert.equal(down.state.audits.length, 1, 'the Read audit is still written');
});

test('Admins can read any client\'s accounts with balances, audited as their read, but not close them', async t => {
  // The client is assigned to AGENT_B, so the Admin read must not depend on assignment.
  const { call, state } = await setup(t, { agentId: AGENT_B, summaries: { [ACCOUNT_ID]: { netFlow: '0.00' } } });
  const listed = await call(`/api/clients/${CLIENT_ID}/accounts`, 'admin');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items[0].balance, '100.10');
  assert.deepEqual(state.audits.map(audit => [audit.crudAction, audit.entityId, audit.agentId]), [['Read', CLIENT_ID, AGENT_A]]);
  assert.equal((await call('/api/clients/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/accounts', 'admin')).status, 404);
  assert.equal((await call(closePath, 'admin', 'PUT', { body: '{"reason":"x"}', headers: json })).status, 403);
});
