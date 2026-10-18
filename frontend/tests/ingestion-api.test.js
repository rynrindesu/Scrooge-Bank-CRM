import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIngestionApi } from '../src/api/ingestion.js';

const batch = {
    batchId: '11111111-1111-4111-8111-111111111111', sourceFile: 'raw/transactions/2026/10/16/transactions_20261016.csv',
    startTime: '2026-10-16T18:00:03.000Z', endTime: '2026-10-16T18:00:09.000Z', status: 'PartiallySuccessful',
    recordsProcessed: 29, recordsAccepted: 14, recordsRejected: 15, triggeredBy: 'EventDriven', errorMessage: null
};

function fakeGet(response) {
    const calls = [];
    const get = async (baseUrl, path, options) => { calls.push({ baseUrl, path, options }); return response; };
    return { get, calls };
}

test('the list asks the transaction-service address for the admin batches, with the filters in the query', async () => {
    const { get, calls } = fakeGet({ items: [batch], page: 1, pageSize: 20, totalItems: 1 });
    const api = createIngestionApi(get, 'http://svc.test');
    const signal = new AbortController().signal;
    const page = await api.listIngestionBatches({ status: 'Failed', page: 2 }, { signal });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].baseUrl, 'http://svc.test');
    assert.match(calls[0].path, /^\/api\/admin\/ingestion-batches\?/);
    const query = new URLSearchParams(calls[0].path.split('?')[1]);
    assert.equal(query.get('status'), 'Failed');
    assert.equal(query.get('page'), '2');
    assert.equal(calls[0].options.signal, signal);
    assert.equal(page.items[0].status, 'Partially Successful');
    assert.equal(page.totalItems, 1);
});

test('the list works with no filters', async () => {
    const { get, calls } = fakeGet({ items: [], page: 1, pageSize: 20, totalItems: 0 });
    const page = await createIngestionApi(get, 'http://svc.test').listIngestionBatches();
    assert.equal(calls[0].path, '/api/admin/ingestion-batches?page=1&pageSize=20');
    assert.deepEqual(page.items, []);
});

test('opening a batch asks for that one batch, with the id encoded, and maps the rejection details', async () => {
    const { get, calls } = fakeGet({
        ...batch, checksum: 'a'.repeat(64),
        rejectionDetails: [{ row: 3, transactionId: 'tx-3', accountId: 'acc-3', reasons: ['date: must not be in the future'] }]
    });
    const detail = await createIngestionApi(get, 'http://svc.test').getIngestionBatch('a/b c');
    assert.equal(calls[0].path, '/api/admin/ingestion-batches/a%2Fb%20c');
    assert.equal(detail.checksum, 'a'.repeat(64));
    assert.deepEqual(detail.rejectionDetails, [
        { row: 3, transactionId: 'tx-3', accountId: 'acc-3', reasons: ['date: must not be in the future'], reason: 'date: must not be in the future' }
    ]);
});

test('an error from the request reaches the caller unchanged', async () => {
    const failure = Object.assign(new Error('Insufficient permissions'), { status: 403 });
    const api = createIngestionApi(async () => { throw failure; }, 'http://svc.test');
    await assert.rejects(api.listIngestionBatches(), (error) => error === failure);
    await assert.rejects(api.getIngestionBatch('x'), (error) => error === failure);
});
