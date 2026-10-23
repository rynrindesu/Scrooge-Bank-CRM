'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const { getAccountBalances, addDecimals } = require('../src/accounts/balances');

const A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
process.env.TRANSACTION_SERVICE_URL = 'http://transactions.test/';

function mockCall(data) {
  const calls = [];
  const callService = async (url, options) => {
    calls.push({ url, options });
    return { status: 200, data: typeof data === 'function' ? data(options.body) : data };
  };
  return { calls, callService };
}

test('decimal addition never goes through floating point', () => {
  assert.equal(addDecimals('100.10', '-100.10'), '0.00');
  assert.equal(addDecimals('0.1', '0.2'), '0.30');
  assert.equal(addDecimals('0.00', '-150.25'), '-150.25');
  assert.equal(addDecimals('10.00', '-10.01'), '-0.01');
  assert.equal(addDecimals('-0.00', '0'), '0.00');
  assert.equal(addDecimals('123456789012345678.90', '0.10'), '123456789012345679.00');
  for (const bad of ['1.005', '1e3', '', '1,000.00', ' 1.00', null]) {
    assert.throws(() => addDecimals('0.00', bad), String(bad));
  }
});

test('one call for all accounts returns balance, as-of and pending count per account', async () => {
  const { calls, callService } = mockCall({
    items: [{ accountId: A, netFlow: '-150.25', pendingCount: 2, lastTransactionDate: '2026-10-15T08:00:00Z' }],
    asOf: '2026-10-16T15:59:59Z'
  });
  const balances = await getAccountBalances([
    { accountId: A, initialDeposit: '1000.00' }, { accountId: B, initialDeposit: '0.00' }
  ], { callService });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://transactions.test/api/transactions/account-summaries');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(calls[0].options.body, { accountIds: [A, B] });
  assert.equal(calls[0].options.timeoutMs, 3000);
  assert.deepEqual(balances.get(A), { balance: '849.75', balanceAsOf: '2026-10-16T15:59:59Z', pendingCount: 2 });
  // Missing from items: no transactions yet.
  assert.deepEqual(balances.get(B), { balance: '0.00', balanceAsOf: '2026-10-16T15:59:59Z', pendingCount: 0 });
});

test('no accounts means no call; more than 100 accounts are split into calls of 100', async () => {
  const none = mockCall({ items: [], asOf: null });
  assert.equal((await getAccountBalances([], none)).size, 0);
  assert.equal(none.calls.length, 0);

  const many = Array.from({ length: 150 }, (_, i) => ({
    accountId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, initialDeposit: '1.00'
  }));
  const { calls, callService } = mockCall(() => ({ items: [], asOf: null }));
  const balances = await getAccountBalances(many, { callService });
  assert.deepEqual(calls.map(call => call.options.body.accountIds.length), [100, 50]);
  assert.equal(balances.size, 150);
  assert.equal(balances.get(many[149].accountId).balanceAsOf, null);
});

test('an unavailable or malformed transaction-service answer is DEPENDENCY_UNAVAILABLE', async () => {
  const accounts = [{ accountId: A, initialDeposit: '0.00' }];
  const down = async () => { throw new shared.AppError('DEPENDENCY_UNAVAILABLE'); };
  await assert.rejects(getAccountBalances(accounts, { callService: down }), { code: 'DEPENDENCY_UNAVAILABLE' });
  for (const data of [
    null, {}, { items: {} },
    { items: [{ accountId: B, netFlow: '0.00', pendingCount: 0 }] },
    { items: [{ accountId: A, netFlow: 12.5, pendingCount: 0 }] },
    { items: [{ accountId: A, netFlow: '1.005', pendingCount: 0 }] },
    { items: [{ accountId: A, netFlow: '0.00', pendingCount: -1 }] },
    { items: [{ accountId: A, netFlow: '0.00' }] }
  ]) {
    await assert.rejects(getAccountBalances(accounts, mockCall(data)), { code: 'DEPENDENCY_UNAVAILABLE' }, JSON.stringify(data));
  }
  const saved = process.env.TRANSACTION_SERVICE_URL;
  delete process.env.TRANSACTION_SERVICE_URL;
  try {
    await assert.rejects(getAccountBalances(accounts, mockCall({ items: [] })), { code: 'DEPENDENCY_UNAVAILABLE' });
  } finally {
    process.env.TRANSACTION_SERVICE_URL = saved;
  }
});
