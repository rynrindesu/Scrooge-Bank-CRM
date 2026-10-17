import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransactionsApi } from '../src/api/transactions.js';

const row = {
    transactionId: '11111111-0000-4000-8000-000000000001', clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    transactionType: 'Withdrawal', amount: '51.77', date: '2026-10-14T16:07:15.000Z', status: 'Completed', batchId: null
};

function fakeGet(response) {
    const calls = [];
    const get = async (baseUrl, path, options) => { calls.push({ baseUrl, path, options }); return response; };
    return { get, calls };
}

test('the list asks the transaction-service address for the admin transactions, with the filters in the query', async () => {
    const { get, calls } = fakeGet({ items: [row], page: 1, pageSize: 20, totalItems: 1 });
    const api = createTransactionsApi(get, 'http://svc.test');
    const signal = new AbortController().signal;
    const page = await api.listTransactions({ status: 'Completed', transactionType: 'Withdrawal', page: 2 }, { signal });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].baseUrl, 'http://svc.test');
    assert.match(calls[0].path, /^\/api\/admin\/transactions\?/);
    const query = new URLSearchParams(calls[0].path.split('?')[1]);
    assert.equal(query.get('status'), 'Completed');
    assert.equal(query.get('transactionType'), 'Withdrawal');
    assert.equal(query.get('page'), '2');
    assert.equal(calls[0].options.signal, signal);
    assert.equal(page.items[0].type, 'Withdrawal');
    assert.equal(page.items[0].amount, '51.77');
    assert.equal(page.totalItems, 1);
});

test('the list works with no filters', async () => {
    const { get, calls } = fakeGet({ items: [], page: 1, pageSize: 20, totalItems: 0 });
    const page = await createTransactionsApi(get, 'http://svc.test').listTransactions();
    assert.equal(calls[0].path, '/api/admin/transactions?page=1&pageSize=20');
    assert.deepEqual(page.items, []);
});

test('an error from the request reaches the screen unchanged', async () => {
    const failure = Object.assign(new Error('nope'), { status: 403 });
    const api = createTransactionsApi(async () => { throw failure; }, 'http://svc.test');
    await assert.rejects(() => api.listTransactions(), (e) => e === failure);
});
