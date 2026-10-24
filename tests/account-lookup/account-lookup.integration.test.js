'use strict';

/**
 * The ingestion Lambda's `api` account lookup against the real client-service app, with no AWS, Cognito or database:
 *   - it gets the same answers as the `stub` mode reads from the same accounts.json fixture
 *   - more than 100 accounts go out in groups of 100
 *   - the endpoint refuses a caller without the service token
 * Run:  node --test tests/account-lookup/account-lookup.integration.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocalServices, loadAccounts, FIXTURE_PATH } = require('./servers');

const ingestion = '../../transaction-service/lambdas/ingestion/src/accounts';
const { createStubLookup } = require(`${ingestion}/stub`);
const { createApiLookup } = require(`${ingestion}/api`);

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const fixture = loadAccounts();
const synthetic = Array.from({ length: 120 }, () => ({ accountId: randomUUID(), clientId: randomUUID(), accountStatus: 'Active' }));
let services;

test.before(async () => { services = await startLocalServices({ accounts: [...fixture, ...synthetic] }); });
test.after(async () => { await services.stop(); });
test.beforeEach(() => { services.lookups.length = 0; });

test('api mode answers exactly like stub mode for the accounts in the fixture, and leaves an unknown account out', async () => {
  const ids = [...fixture.map(a => a.accountId), randomUUID()];
  const fromStub = await createStubLookup({ fixturePath: FIXTURE_PATH, logger: quiet })(ids);
  const fromApi = await createApiLookup({ env: services.lambdaEnv, logger: quiet })(ids);
  assert.deepEqual(fromApi, fromStub);
  assert.equal(Object.keys(fromApi).length, fixture.length);
  assert.deepEqual(services.lookups, [fixture.length + 1], 'one call for the whole file');
});

test('153 different accounts are sent in two calls of 100 and 53, and all of them come back', async () => {
  const all = [...fixture, ...synthetic];
  const found = await createApiLookup({ env: services.lambdaEnv, logger: quiet })(all.map(a => a.accountId));
  assert.deepEqual(services.lookups, [100, 53]);
  assert.equal(Object.keys(found).length, all.length);
  assert.deepEqual(found[synthetic[0].accountId], { clientId: synthetic[0].clientId, accountStatus: 'Active' });
});

test('the endpoint refuses a caller without the service token, and a request of more than 100 accounts', async () => {
  const url = `${services.lambdaEnv.CLIENT_SERVICE_URL}/api/accounts/lookup`;
  const post = (token, accountIds) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ accountIds })
  });
  assert.equal((await post(null, [randomUUID()])).status, 401);
  assert.equal((await post('not-the-token', [randomUUID()])).status, 401);
  assert.equal((await post('local-service-token', Array.from({ length: 101 }, () => randomUUID()))).status, 400);
  assert.deepEqual(services.lookups, [], 'none of these reached the database');
});
