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

test('a client list asks for that client with the account filter, and never sends a clientId filter', async () => {
    const { get, calls } = fakeGet({ items: [row], page: 1, pageSize: 10, totalItems: 1 });
    const api = createTransactionsApi(get, 'http://svc.test');
    const client = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const account = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const signal = new AbortController().signal;
    const page = await api.listClientTransactions(client, { accountId: account, status: 'Failed', clientId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', page: 2 }, { signal });
    assert.match(calls[0].path, new RegExp(`^/api/clients/${client}/transactions\\?`));
    const query = new URLSearchParams(calls[0].path.split('?')[1]);
    assert.equal(query.get('accountId'), account);
    assert.equal(query.get('status'), 'Failed');
    assert.equal(query.get('page'), '2');
    assert.equal(query.has('clientId'), false);
    assert.equal(calls[0].options.signal, signal);
    assert.equal(page.items[0].type, 'Withdrawal');
});

test('the summary asks for that client with the days and account, and maps the totals', async () => {
    const { get, calls } = fakeGet({ days: 30, totalDeposits: '5.00', totalWithdrawals: '2.00', netFlow: '3.00', daily: [{ date: '2026-10-17', deposits: '5.00', withdrawals: '2.00' }] });
    const api = createTransactionsApi(get, 'http://svc.test');
    const summary = await api.getClientTransactionSummary('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { days: 30, accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    assert.equal(calls[0].path, '/api/clients/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/transactions/summary?days=30&accountId=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    assert.equal(summary.netFlow, '3.00');
    assert.equal(summary.daily.length, 1);
});

test('opening a transaction asks for that one transaction, with the id encoded, and maps the detail', async () => {
    const { get, calls } = fakeGet({ ...row, sourceFile: 'raw/transactions/2026/10/14/transactions_20261014.csv', ingestedAt: '2026-10-14T18:00:09.000Z' });
    const api = createTransactionsApi(get, 'http://svc.test');
    const signal = new AbortController().signal;
    const detail = await api.getTransaction('11111111-0000-4000-8000-000000000001', { signal });
    assert.equal(calls[0].path, '/api/transactions/11111111-0000-4000-8000-000000000001');
    assert.equal(calls[0].options.signal, signal);
    assert.equal(detail.sourceFile, 'raw/transactions/2026/10/14/transactions_20261014.csv');
    assert.equal(detail.type, 'Withdrawal');
    await api.getTransaction('a/b?c');
    assert.equal(calls[1].path, '/api/transactions/a%2Fb%3Fc');
});
