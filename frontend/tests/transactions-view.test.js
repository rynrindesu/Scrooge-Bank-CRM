import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transactionsQuery, mapTransaction, mapTransactionPage, formatAmount, isUuid, summaryQuery, mapSummary, weeklyBuckets, niceCeil, axisLabel, signedAmount, mapTransactionDetail } from '../src/api/transactions-view.js';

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
        type: 'Deposit', amount: '1500.00', date: apiRow.date, status: 'Completed', currency: null
    });
});

test('the account currency is kept when the API sends it, and is null when it does not', () => {
    assert.equal(mapTransaction({ ...apiRow, currency: 'USD' }).currency, 'USD');
    assert.equal(mapTransaction({ ...apiRow, currency: null }).currency, null);
    assert.equal(mapTransaction({ ...apiRow, currency: 5 }).currency, null);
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

test('the summary query asks for the days, and for the account only when it is a UUID', () => {
    assert.equal(summaryQuery(), 'days=30');
    assert.equal(summaryQuery({ days: 7 }), 'days=7');
    assert.equal(summaryQuery({ days: 500 }), 'days=90');
    assert.equal(summaryQuery({ days: 'x' }), 'days=30');
    const q = new URLSearchParams(summaryQuery({ accountId: ` ${apiRow.accountId.toUpperCase()} ` }));
    assert.equal(q.get('accountId'), apiRow.accountId);
    assert.equal(summaryQuery({ accountId: 'nope' }), 'days=30');
});

test('a summary keeps its totals as text, and a missing reply is zeros with no days', () => {
    const api = { days: 7, from: 'x', to: 'y', totalDeposits: '5.00', totalWithdrawals: '2.50', netFlow: '2.50', daily: [{ date: '2026-10-17', deposits: '5.00', withdrawals: '2.50', extra: 1 }] };
    assert.deepEqual(mapSummary(api), { days: 7, totalDeposits: '5.00', totalWithdrawals: '2.50', netFlow: '2.50', daily: [{ date: '2026-10-17', deposits: '5.00', withdrawals: '2.50' }] });
    assert.deepEqual(mapSummary(undefined), { days: 30, totalDeposits: '0.00', totalWithdrawals: '0.00', netFlow: '0.00', daily: [] });
});

test('days are grouped into weeks from the first day, the last week may be shorter, and each week adds up its days', () => {
    const daily = Array.from({ length: 30 }, (_, i) => ({ date: `d${i}`, deposits: '1.50', withdrawals: '0.50' }));
    const weeks = weeklyBuckets(daily);
    assert.equal(weeks.length, 5);
    assert.deepEqual([weeks[0].fromDate, weeks[0].toDate, weeks[0].deposits, weeks[0].withdrawals], ['d0', 'd6', 10.5, 3.5]);
    assert.deepEqual([weeks[4].fromDate, weeks[4].toDate, weeks[4].deposits], ['d28', 'd29', 3]);
    assert.deepEqual(weeklyBuckets([]), []);
    assert.deepEqual(weeklyBuckets(undefined), []);
});

test('the top of the chart is a round number above the largest bar', () => {
    assert.equal(niceCeil(0), 1);
    assert.equal(niceCeil(-4), 1);
    assert.equal(niceCeil(1), 1);
    assert.equal(niceCeil(1.4), 2);
    assert.equal(niceCeil(230), 500);
    assert.equal(niceCeil(5400), 10000);
    assert.equal(axisLabel(0), '0');
    assert.equal(axisLabel(500), '500');
    assert.equal(axisLabel(2500), '2.5k');
    assert.equal(axisLabel(10000), '10k');
    assert.equal(axisLabel(2500000), '2.5M');
});

test('a signed amount puts the sign in front, with separators, and zero has none', () => {
    assert.equal(signedAmount('1500.00'), '+1,500.00');
    assert.equal(signedAmount('-74.91'), '−74.91');
    assert.equal(signedAmount('-1234.50'), '−1,234.50');
    assert.equal(signedAmount('0.00'), '0.00');
    assert.equal(signedAmount('-0.00'), '0.00');
});

test('a transaction detail adds the batch, source file and ingestion time, and a missing field is null', () => {
    const full = mapTransactionDetail({ ...apiRow, sourceFile: 'raw/transactions/2026/10/14/transactions_20261014.csv', ingestedAt: '2026-10-14T18:00:09.000Z' });
    assert.deepEqual(full, {
        transactionId: apiRow.transactionId, clientId: CLIENT, accountId: apiRow.accountId, type: 'Deposit', amount: '1500.00',
        date: apiRow.date, status: 'Completed', currency: null, batchId: apiRow.batchId,
        sourceFile: 'raw/transactions/2026/10/14/transactions_20261014.csv', ingestedAt: '2026-10-14T18:00:09.000Z'
    });
    const bare = mapTransactionDetail({ ...apiRow, batchId: null });
    assert.equal(bare.batchId, null);
    assert.equal(bare.sourceFile, null);
    assert.equal(bare.ingestedAt, null);
});
