import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransactionsCache } from '../src/api/transactions-cache.js';
import { createTransactionsApi } from '../src/api/transactions.js';

const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TXN = '11111111-0000-4000-8000-000000000001';
const row = { transactionId: TXN, clientId: CLIENT, accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', transactionType: 'Deposit', amount: '10.00', date: '2026-10-14T16:07:15.000Z', status: 'Completed', batchId: null };
const page = { items: [row], page: 1, pageSize: 20, totalItems: 1 };

const clock = () => { let t = 0; return { now: () => t, tick: ms => { t += ms; } }; };

test('an entry is returned until it expires, then dropped', () => {
    const c = clock();
    const cache = createTransactionsCache({ now: c.now, ttlMs: 1000 });
    cache.set('/k', 'v');
    assert.equal(cache.get('/k'), 'v');
    c.tick(999);
    assert.equal(cache.get('/k'), 'v');
    c.tick(1);
    assert.equal(cache.get('/k'), undefined);
    assert.equal(cache.size, 0);
});

test('past the limit the oldest list entry goes, and details have their own limit', () => {
    const cache = createTransactionsCache({ maxEntries: 2, maxDetailEntries: 1 });
    cache.set('/api/clients/a/transactions?p=1', 1);
    cache.set('/api/transactions/t1', 'd1');
    cache.set('/api/clients/a/transactions?p=2', 2);
    cache.set('/api/clients/a/transactions?p=3', 3);
    assert.equal(cache.get('/api/clients/a/transactions?p=1'), undefined);
    assert.equal(cache.get('/api/clients/a/transactions?p=2'), 2);
    assert.equal(cache.get('/api/transactions/t1'), 'd1', 'opening lists did not push out the detail');
    cache.set('/api/transactions/t2', 'd2');
    assert.equal(cache.get('/api/transactions/t1'), undefined);
    assert.equal(cache.get('/api/transactions/t2'), 'd2');
});

test('past the detail limit the least recently used detail goes, not the oldest', () => {
    const c = clock();
    const cache = createTransactionsCache({ now: c.now, ttlMs: 1000, maxDetailEntries: 2 });
    cache.set('/api/transactions/t1', 'd1');
    cache.set('/api/transactions/t2', 'd2');
    assert.equal(cache.get('/api/transactions/t1'), 'd1', 'reading t1 makes t2 the least recently used');
    cache.set('/api/transactions/t3', 'd3');
    assert.equal(cache.get('/api/transactions/t2'), undefined);
    assert.equal(cache.get('/api/transactions/t1'), 'd1');
    c.tick(1000);
    assert.equal(cache.get('/api/transactions/t1'), undefined, 'reading a detail does not extend its time limit');
});

test('past the list limit the least recently used list or totals entry goes', () => {
    const cache = createTransactionsCache({ maxEntries: 2 });
    cache.set('/api/clients/a/transactions?p=1', 1);
    cache.set('/api/clients/a/transactions/summary?days=30', 2);
    assert.equal(cache.get('/api/clients/a/transactions?p=1'), 1, 'reading page 1 makes the totals the least recently used');
    cache.set('/api/clients/b/transactions?p=1', 3);
    assert.equal(cache.get('/api/clients/a/transactions/summary?days=30'), undefined);
    assert.equal(cache.get('/api/clients/a/transactions?p=1'), 1);
    assert.equal(cache.get('/api/clients/b/transactions?p=1'), 3);
});

test('clear empties everything, clearClient empties one client and the details', () => {
    const cache = createTransactionsCache();
    cache.set('/api/clients/a/transactions?p=1', 1);
    cache.set('/api/clients/b/transactions?p=1', 2);
    cache.set('/api/transactions/t1', 3);
    cache.clearClient('a');
    assert.equal(cache.get('/api/clients/a/transactions?p=1'), undefined);
    assert.equal(cache.get('/api/transactions/t1'), undefined);
    assert.equal(cache.get('/api/clients/b/transactions?p=1'), 2);
    cache.clear();
    assert.equal(cache.size, 0);
});

function counting(response) {
    const calls = [];
    return { calls, get: async (baseUrl, path) => { calls.push(path); return typeof response === 'function' ? response(path) : response; } };
}

test('the same list, totals and details are read from the service once', async () => {
    const { get, calls } = counting(page);
    const api = createTransactionsApi(get, 'http://svc.test');
    const first = await api.listClientTransactions(CLIENT, { page: 1 });
    const again = await api.listClientTransactions(CLIENT, { page: 1 });
    assert.equal(calls.length, 1);
    assert.deepEqual(again, first);
    await api.listClientTransactions(CLIENT, { page: 2 });
    await api.listClientTransactions(CLIENT, { page: 1, status: 'Failed' });
    await api.listClientTransactions(CLIENT, { page: 1, accountId: row.accountId });
    assert.equal(calls.length, 4, 'each page and filter combination has its own entry');
});

test('totals and a transaction detail are cached too', async () => {
    const summary = { days: 30, totalDeposits: '1.00', totalWithdrawals: '0.00', netFlow: '1.00', daily: [] };
    const { get, calls } = counting(path => (path.includes('/summary') ? summary : row));
    const api = createTransactionsApi(get, 'http://svc.test');
    await api.getClientTransactionSummary(CLIENT, { days: 30 });
    await api.getClientTransactionSummary(CLIENT, { days: 30 });
    await api.getTransaction(TXN);
    await api.getTransaction(TXN);
    assert.equal(calls.length, 2);
});

test('a failed read is not kept, so the next one tries the service again', async () => {
    let fail = true;
    const calls = [];
    const get = async (b, path) => { calls.push(path); if (fail) throw new Error('down'); return page; };
    const api = createTransactionsApi(get, 'http://svc.test');
    await assert.rejects(api.listClientTransactions(CLIENT));
    fail = false;
    await api.listClientTransactions(CLIENT);
    assert.equal(calls.length, 2);
});

test('refreshing a client makes the next read go to the service', async () => {
    const { get, calls } = counting(page);
    const api = createTransactionsApi(get, 'http://svc.test');
    await api.listClientTransactions(CLIENT);
    api.refreshClient(CLIENT);
    await api.listClientTransactions(CLIENT);
    assert.equal(calls.length, 2);
});

test('the Admin list is not cached', async () => {
    const { get, calls } = counting(page);
    const api = createTransactionsApi(get, 'http://svc.test');
    await api.listTransactions();
    await api.listTransactions();
    assert.equal(calls.length, 2);
});
