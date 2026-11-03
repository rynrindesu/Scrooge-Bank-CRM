import test from 'node:test';
import assert from 'node:assert/strict';
import {
    RECENT_ERROR_MESSAGE, RECENT_LOADING, loadRecentTransactions, recentTransactionsView, toRecentTransactions
} from '../src/recent-transactions.js';

const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row = (n) => ({ transactionId: `11111111-0000-4000-8000-00000000000${n}`, transactionType: 'Deposit', amount: '10.00', date: `2026-10-0${n}T00:00:00.000Z` });
const five = [1, 2, 3, 4, 5].map(row);
const snapshot = (overrides = {}) => ({
    client: { clientId: CLIENT }, accounts: { items: [] }, recentTransactions: { items: five, page: 1, pageSize: 5, totalItems: 5 },
    recentInteractions: [], goals: [], unavailable: [], ...overrides
});
const answers = (value) => async () => value;
const fails = (error) => async () => { throw error; };

test('1. five transactions: the card is ready, shows the rows and offers View All', async () => {
    const state = await loadRecentTransactions(answers(snapshot()), CLIENT);
    assert.equal(state.phase, 'ready');
    assert.deepEqual(state.items, five);
    assert.deepEqual(recentTransactionsView(state), { loading: false, rows: true, empty: false, error: false, retry: false, viewAll: true });
});

test('2. a successful load with no transactions says so and does not offer View All', async () => {
    const state = await loadRecentTransactions(answers(snapshot({ recentTransactions: { items: [], page: 1, pageSize: 5, totalItems: 0 } })), CLIENT);
    assert.equal(state.phase, 'ready');
    assert.deepEqual(recentTransactionsView(state), { loading: false, rows: false, empty: true, error: false, retry: false, viewAll: false });
});

test('3. a snapshot request that fails is an error, never "No transactions", and View All is offered', async () => {
    for (const status of [401, 403, 404, 500, 503, undefined]) {
        const state = await loadRecentTransactions(fails(Object.assign(new Error('failed'), { status })), CLIENT);
        assert.equal(state.phase, 'error', `status ${status}`);
        assert.equal(state.message, RECENT_ERROR_MESSAGE);
        assert.deepEqual(recentTransactionsView(state), { loading: false, rows: false, empty: false, error: true, retry: true, viewAll: true }, `status ${status}`);
    }
});

test('4. a 200 with recentTransactions null (transaction-service down) is an error', async () => {
    const state = await loadRecentTransactions(answers(snapshot({ recentTransactions: null, unavailable: ['recentTransactions'] })), CLIENT);
    assert.equal(state.phase, 'error');
    assert.equal(recentTransactionsView(state).empty, false);
    assert.equal(recentTransactionsView(state).viewAll, true);
});

test('5. a missing recentTransactions, or items that are not a list, is an error', () => {
    for (const bad of [{}, { recentTransactions: undefined }, { recentTransactions: {} }, { recentTransactions: { items: null } }, { recentTransactions: { items: 'x' } }, null, undefined]) {
        assert.equal(toRecentTransactions(bad).phase, 'error', JSON.stringify(bad));
    }
});

test('6. other sections being down does not break the card when the transactions are there', async () => {
    const state = await loadRecentTransactions(answers(snapshot({ accounts: null, goals: null, recentInteractions: null, unavailable: ['accounts', 'recentInteractions', 'goals'] })), CLIENT);
    assert.equal(state.phase, 'ready');
    assert.deepEqual(state.items, five);
});

test('7. a request that was cancelled is ignored, whether it fails or succeeds', async () => {
    const aborted = new AbortController();
    aborted.abort();
    assert.equal(await loadRecentTransactions(fails(new DOMException('aborted', 'AbortError')), CLIENT, { signal: aborted.signal }), null);
    assert.equal(await loadRecentTransactions(answers(snapshot()), CLIENT, { signal: aborted.signal }), null);
});

test('8. before the call settles the card is loading and offers nothing', () => {
    assert.deepEqual(recentTransactionsView(RECENT_LOADING), { loading: true, rows: false, empty: false, error: false, retry: false, viewAll: false });
});

test('9. Retry runs the same load again: error first, then ready, or error again', async () => {
    let attempt = 0;
    const flaky = async () => { attempt += 1; if (attempt === 1) throw new Error('down'); return snapshot(); };
    assert.equal((await loadRecentTransactions(flaky, CLIENT)).phase, 'error');
    assert.equal((await loadRecentTransactions(flaky, CLIENT)).phase, 'ready');
    const alwaysDown = fails(new Error('down'));
    assert.equal((await loadRecentTransactions(alwaysDown, CLIENT)).phase, 'error');
    assert.equal((await loadRecentTransactions(alwaysDown, CLIENT)).phase, 'error');
});

test('10. the error message is the agreed text', () => {
    assert.equal(RECENT_ERROR_MESSAGE, 'Recent transactions could not be loaded. Use View All Transactions to see the full history.');
});

test('11. an answer that arrives after the client changed is dropped, the new one is used', async () => {
    let resolveOld;
    const old = new AbortController();
    const slow = () => new Promise((resolve) => { resolveOld = resolve; });
    const pending = loadRecentTransactions(slow, 'old-client', { signal: old.signal });
    old.abort(); // the card moved to another client
    resolveOld(snapshot());
    assert.equal(await pending, null);
    const current = await loadRecentTransactions(answers(snapshot()), 'new-client', { signal: new AbortController().signal });
    assert.equal(current.phase, 'ready');
});

test('the snapshot is asked for the right client with the cancel signal', async () => {
    const calls = [];
    const signal = new AbortController().signal;
    await loadRecentTransactions(async (clientId, options) => { calls.push({ clientId, options }); return snapshot(); }, CLIENT, { signal });
    assert.deepEqual(calls, [{ clientId: CLIENT, options: { signal } }]);
});
