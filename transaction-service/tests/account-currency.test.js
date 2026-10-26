'use strict';
/**
 * Tests src/lib/account-currency.js, which asks client-service for the currency of the accounts on one page of the
 * Admin transaction list. The service call is a fake, so no network is used. Checks:
 *   - one POST to /api/accounts/lookup with the distinct, lower-case IDs, answered as a lower-case ID -> currency map
 *   - more than 100 accounts go out in groups of 100
 *   - it never throws: an unset address, a failed call or an answer that is not understood gives an empty result
 *   - nothing is asked for an empty list, and IDs are never logged
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountCurrency } = require('../src/lib/account-currency');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BASE = 'http://client.example.test';
const ids = (count) => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);

function withCall(answer) {
  const calls = [];
  const call = async (url, options) => { calls.push({ url, options }); return answer(options.body, calls.length); };
  return { calls, currency: createAccountCurrency({ call, baseUrl: BASE }) };
}

test('one POST with the distinct lower-case IDs, answered as a map of ID to currency', async () => {
  const { calls, currency } = withCall(() => ({ data: { accounts: [{ accountId: A, clientId: 'x', accountStatus: 'Active', currency: 'SGD' }, { accountId: B.toUpperCase(), currency: 'USD' }] } }));
  const found = await currency.lookup([A, A.toUpperCase(), B]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/accounts/lookup`);
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(calls[0].options.body, { accountIds: [A, B] });
  assert.deepEqual([...found], [[A, 'SGD'], [B, 'USD']]);
});

test('a trailing slash on the address does not double up, and unknown accounts are simply absent', async () => {
  const calls = [];
  const currency = createAccountCurrency({ call: async (url) => { calls.push(url); return { data: { accounts: [] } }; }, baseUrl: `${BASE}//` });
  assert.equal((await currency.lookup([A])).size, 0);
  assert.equal(calls[0], `${BASE}/api/accounts/lookup`);
});

test('more than 100 accounts go out in groups of 100, and the answers are merged', async () => {
  const all = ids(150);
  const { calls, currency } = withCall(({ accountIds }) => ({ data: { accounts: accountIds.map((accountId) => ({ accountId, currency: 'EUR' })) } }));
  const found = await currency.lookup(all);
  assert.deepEqual(calls.map((c) => c.options.body.accountIds.length), [100, 50]);
  assert.equal(found.size, 150);
});

test('an empty list asks nothing', async () => {
  const { calls, currency } = withCall(() => ({ data: { accounts: [] } }));
  assert.equal((await currency.lookup([])).size, 0);
  assert.equal(calls.length, 0);
});

test('without CLIENT_SERVICE_URL nothing is called and the result is empty', async () => {
  let called = 0;
  const currency = createAccountCurrency({ call: async () => { called += 1; return { data: {} }; }, baseUrl: '' });
  assert.equal((await currency.lookup([A])).size, 0);
  assert.equal(called, 0);
});

test('a failed call gives an empty result instead of an error, even if only the second group fails', async () => {
  const all = ids(120);
  const { currency } = withCall(({ accountIds }, n) => {
    if (n === 2) throw new Error('client-service is down');
    return { data: { accounts: accountIds.map((accountId) => ({ accountId, currency: 'SGD' })) } };
  });
  const found = await currency.lookup(all);
  assert.equal(found.size, 0, 'all or nothing: a list with only some currencies would mislead');
});

test('an answer that is not understood is ignored, and a bad currency is skipped', async () => {
  assert.equal((await withCall(() => ({ data: null })).currency.lookup([A])).size, 0);
  assert.equal((await withCall(() => ({ data: { accounts: 'none' } })).currency.lookup([A])).size, 0);
  const mixed = await withCall(() => ({ data: { accounts: [{ accountId: A, currency: 'sgd' }, { accountId: B, currency: 'GBP' }, null, { currency: 'USD' }] } })).currency.lookup([A, B]);
  assert.deepEqual([...mixed], [[B, 'GBP']]);
});
