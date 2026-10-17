import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transactionsQuery, mapTransaction, mapTransactionPage, formatAmount, isUuid } from '../src/api/transactions-view.js';

const CLIENT = 'AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const apiRow = {
    transactionId: '11111111-0000-4000-8000-000000000001', clientId: CLIENT, accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    transactionType: 'Deposit', amount: '1500.00', date: '2026-10-14T16:07:15.000Z', status: 'Completed', batchId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
};

test('no filters asks for the first page of 20', () => {
    assert.equal(transactionsQuery(), 'page=1&pageSize=20');
});

test('every filter goes into the query, and IDs are sent in lower case', () => {
    const q = new URLSearchParams(transactionsQuery({ status: 'Pending', transactionType: 'Withdrawal', clientId: ` ${CLIENT} `, accountId: apiRow.accountId, page: 3, pageSize: 50 }));
    assert.equal(q.get('status'), 'Pending');
    assert.equal(q.get('transactionType'), 'Withdrawal');
    assert.equal(q.get('clientId'), CLIENT.toLowerCase());
    assert.equal(q.get('accountId'), apiRow.accountId);
    assert.equal(q.get('page'), '3');
    assert.equal(q.get('pageSize'), '50');
});

test('values the API would refuse are left out', () => {
    const q = new URLSearchParams(transactionsQuery({ status: 'Nope', transactionType: 'Transfer', clientId: 'not-a-uuid', accountId: '', from: 'yesterday', to: '2026-13-45x', page: 0, pageSize: 1000 }));
    assert.deepEqual([...q.keys()].sort(), ['page', 'pageSize']);
    assert.equal(q.get('page'), '1');
    assert.equal(q.get('pageSize'), '100');
});

test('the dates are Singapore days: from is the start of the day, to the end of it, both as UTC', () => {
    const q = new URLSearchParams(transactionsQuery({ from: '2026-10-15', to: '2026-10-15' }));
    assert.equal(q.get('from'), '2026-10-14T16:00:00.000Z');
    assert.equal(q.get('to'), '2026-10-15T15:59:59.999Z');
});

test('isUuid accepts a UUID in either case, with spaces around it, and nothing else', () => {
    assert.equal(isUuid(CLIENT), true);
    assert.equal(isUuid(` ${apiRow.accountId} `), true);
    assert.equal(isUuid('abc'), false);
    assert.equal(isUuid(undefined), false);
});

test('a transaction keeps the fields the screen needs and drops the rest', () => {
    assert.deepEqual(mapTransaction(apiRow), {
        transactionId: apiRow.transactionId, clientId: CLIENT, accountId: apiRow.accountId,
        type: 'Deposit', amount: '1500.00', date: apiRow.date, status: 'Completed'
    });
});

test('a page maps its items and keeps the paging numbers; a bad reply is an empty page', () => {
    const page = mapTransactionPage({ items: [apiRow], page: 2, pageSize: 20, totalItems: 41 });
    assert.equal(page.items.length, 1);
    assert.deepEqual([page.page, page.pageSize, page.totalItems], [2, 20, 41]);
    assert.deepEqual(mapTransactionPage(undefined), { items: [], page: 1, pageSize: 20, totalItems: 0 });
});

test('amounts get thousands separators while staying text', () => {
    assert.equal(formatAmount('1500.00'), '1,500.00');
    assert.equal(formatAmount('1234567.89'), '1,234,567.89');
    assert.equal(formatAmount('51.77'), '51.77');
    assert.equal(formatAmount('999.00'), '999.00');
    assert.equal(formatAmount('oops'), 'oops');
});
