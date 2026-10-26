import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingestionQuery, mapBatch, mapBatchDetail, mapBatchPage, pageOf, triggerErrorMessage, batchesSince, summariseRun } from '../src/api/ingestion-view.js';

const api = {
    batchId: '11111111-1111-4111-8111-111111111111',
    sourceFile: 'raw/transactions/2026/10/16/transactions_20261016.csv',
    startTime: '2026-10-16T18:00:03.000Z',
    endTime: '2026-10-16T18:00:09.000Z',
    status: 'PartiallySuccessful',
    recordsProcessed: 29,
    recordsAccepted: 14,
    recordsRejected: 15,
    triggeredBy: 'EventDriven',
    errorMessage: null
};

test('a batch is mapped to the names and labels the screen uses', () => {
    assert.deepEqual(mapBatch(api), {
        batchId: api.batchId,
        sourceFile: api.sourceFile,
        startedAt: api.startTime,
        completedAt: api.endTime,
        status: 'Partially Successful',
        processed: 29,
        accepted: 14,
        rejected: 15,
        triggeredBy: 'Ingestion Scheduler',
        errorMessage: null
    });
});

test('statuses: Successful and Failed keep their names, PartiallySuccessful gets a space', () => {
    assert.equal(mapBatch({ ...api, status: 'Successful' }).status, 'Successful');
    assert.equal(mapBatch({ ...api, status: 'Failed' }).status, 'Failed');
    assert.equal(mapBatch({ ...api, status: 'PartiallySuccessful' }).status, 'Partially Successful');
    assert.equal(mapBatch({ ...api, status: 'SomethingNew' }).status, 'SomethingNew');
});

test('triggered by: the schedule is the Ingestion Scheduler, an Admin run says Admin, anything else passes through', () => {
    assert.equal(mapBatch({ ...api, triggeredBy: 'EventDriven' }).triggeredBy, 'Ingestion Scheduler');
    assert.equal(mapBatch({ ...api, triggeredBy: 'Admin' }).triggeredBy, 'Admin');
    assert.equal(mapBatch({ ...api, triggeredBy: 'Other' }).triggeredBy, 'Other');
});

test('a failed run keeps a null file name and its error message', () => {
    const failed = mapBatch({ ...api, status: 'Failed', sourceFile: null, errorMessage: 'Could not connect to the SFTP server' });
    assert.equal(failed.sourceFile, null);
    assert.equal(failed.errorMessage, 'Could not connect to the SFTP server');
    assert.equal(mapBatch({ ...api, sourceFile: '' }).sourceFile, null);
});

test('a batch detail adds the checksum and each rejection with its row, ids and reasons', () => {
    const detail = mapBatchDetail({
        ...api,
        checksum: 'a'.repeat(64),
        rejectionDetails: [
            { row: 3, transactionId: 'tx-3', accountId: 'acc-3', reasons: ['date: must not be in the future'] },
            { row: 5, transactionId: null, accountId: null, reasons: ['row: expected 7 fields but found 3', 'extra'] }
        ]
    });
    assert.equal(detail.checksum, 'a'.repeat(64));
    assert.deepEqual(detail.rejectionDetails, [
        { row: 3, transactionId: 'tx-3', accountId: 'acc-3', reasons: ['date: must not be in the future'], reason: 'date: must not be in the future' },
        { row: 5, transactionId: null, accountId: null, reasons: ['row: expected 7 fields but found 3', 'extra'], reason: 'row: expected 7 fields but found 3; extra' }
    ]);
    assert.equal(detail.status, 'Partially Successful');
});

test('a rejection stored without an account id (older data) still maps, with a null account', () => {
    const detail = mapBatchDetail({ ...api, rejectionDetails: [{ row: 2, transactionId: 'tx-2', reasons: ['x'] }] });
    assert.equal(detail.rejectionDetails[0].accountId, null);
});

test('missing or malformed rejection details become an empty list, never an error', () => {
    assert.deepEqual(mapBatchDetail({ ...api }).rejectionDetails, []);
    assert.deepEqual(mapBatchDetail({ ...api, rejectionDetails: 'nope' }).rejectionDetails, []);
    assert.deepEqual(mapBatchDetail({ ...api, rejectionDetails: [null, { reasons: 'bad' }] }).rejectionDetails.map(r => r.reasons), [[], []]);
});

test('a page of batches keeps the paging numbers, and an empty or malformed page is an empty list', () => {
    assert.deepEqual(mapBatchPage({ items: [api], page: 2, pageSize: 10, totalItems: 11 }).items.map(b => b.batchId), [api.batchId]);
    assert.deepEqual(mapBatchPage({ items: [api], page: 2, pageSize: 10, totalItems: 11 }), {
        items: [mapBatch(api)], page: 2, pageSize: 10, totalItems: 11
    });
    assert.deepEqual(mapBatchPage({ items: [], page: 1, pageSize: 20, totalItems: 0 }).items, []);
    assert.deepEqual(mapBatchPage(undefined), { items: [], page: 1, pageSize: 20, totalItems: 0 });
});

test('the list query defaults to page 1 with 20 per page', () => {
    assert.equal(ingestionQuery(), 'page=1&pageSize=20');
});

test('the list query keeps a known status, and drops an unknown one', () => {
    assert.equal(new URLSearchParams(ingestionQuery({ status: 'PartiallySuccessful' })).get('status'), 'PartiallySuccessful');
    assert.equal(new URLSearchParams(ingestionQuery({ status: 'Partially Successful' })).get('status'), null);
    assert.equal(new URLSearchParams(ingestionQuery({ status: 'all' })).get('status'), null);
});

test('paging values are clamped to what the API accepts', () => {
    const q = new URLSearchParams(ingestionQuery({ page: 3, pageSize: 500 }));
    assert.equal(q.get('page'), '3');
    assert.equal(q.get('pageSize'), '100');
    const bad = new URLSearchParams(ingestionQuery({ page: 0, pageSize: 'x' }));
    assert.equal(bad.get('page'), '1');
    assert.equal(bad.get('pageSize'), '20');
});

test('dates are local calendar days sent as UTC timestamps, with an inclusive end', () => {
    const q = new URLSearchParams(ingestionQuery({ from: '2026-10-04', to: '2026-10-05' }));
    assert.equal(q.get('from'), new Date('2026-10-04T00:00:00').toISOString());
    assert.equal(q.get('to'), new Date('2026-10-05T23:59:59.999').toISOString());
});

test('a value that is not a date is left out', () => {
    const q = new URLSearchParams(ingestionQuery({ from: 'yesterday', to: '2026-13-45' }));
    assert.equal(q.get('from'), null);
    assert.equal(q.get('to'), null);
});

const thirteen = Array.from({ length: 13 }, (_, i) => i + 1);

test('13 rejections at 5 per page make 3 pages: rows 1-5, 6-10 and 11-13', () => {
    const first = pageOf(thirteen, 1, 5);
    assert.deepEqual([first.rows, first.page, first.pages, first.start, first.total], [[1, 2, 3, 4, 5], 1, 3, 0, 13]);
    const second = pageOf(thirteen, 2, 5);
    assert.deepEqual([second.rows, second.start], [[6, 7, 8, 9, 10], 5]);
    const last = pageOf(thirteen, 3, 5);
    assert.deepEqual([last.rows, last.start], [[11, 12, 13], 10]);
});

test('a page number that is too small, too large or not a number is moved to the nearest real page', () => {
    assert.equal(pageOf(thirteen, 0, 5).page, 1);
    assert.equal(pageOf(thirteen, -4, 5).page, 1);
    assert.equal(pageOf(thirteen, 99, 5).page, 3);
    assert.equal(pageOf(thirteen, 'two', 5).page, 1);
    assert.deepEqual(pageOf(thirteen, 99, 5).rows, [11, 12, 13]);
});

test('a list that fits on one page, an empty list and a missing list are one page', () => {
    assert.deepEqual(pageOf([1, 2, 3], 1, 5), { rows: [1, 2, 3], page: 1, pages: 1, start: 0, total: 3 });
    assert.deepEqual(pageOf([], 1, 5), { rows: [], page: 1, pages: 1, start: 0, total: 0 });
    assert.deepEqual(pageOf(undefined, 3, 5), { rows: [], page: 1, pages: 1, start: 0, total: 0 });
    assert.equal(pageOf([1, 2, 3, 4, 5], 1, 5).pages, 1, 'exactly 5 rows is still one page');
    assert.equal(pageOf([1, 2, 3, 4, 5, 6], 1, 5).pages, 2, '6 rows is two pages');
});

test('a failed request for an ingestion run is explained by its status only, never by what the server said', () => {
    assert.match(triggerErrorMessage({ status: 401, message: 'secret detail' }), /session ended/);
    assert.match(triggerErrorMessage({ status: 403 }), /do not have permission/);
    for (const error of [{ status: 503, message: 'SQS arn:aws:sqs:secret' }, { status: 500 }, new Error('network down'), undefined, null]) {
        const message = triggerErrorMessage(error);
        assert.equal(message, 'Ingestion could not be started. Try again later.');
        assert.doesNotMatch(message, /arn:|secret|network/);
    }
});

// ---- following a run the Admin just asked for ----

const REQUESTED_AT = Date.parse('2026-10-24T09:00:00Z');
const adminBatch = (overrides = {}) => ({ batchId: 'b', triggeredBy: 'Admin', status: 'Successful', startedAt: '2026-10-24T09:00:05Z', processed: 39, accepted: 39, rejected: 0, ...overrides });

test('only Admin batches that started at or after the request belong to the run just asked for', () => {
    const batches = [
        adminBatch({ batchId: 'after' }),
        adminBatch({ batchId: 'slightly-before', startedAt: '2026-10-24T08:59:50Z' }), // the clocks may differ by a few seconds
        adminBatch({ batchId: 'much-earlier', startedAt: '2026-10-24T08:00:00Z' }),
        adminBatch({ batchId: 'scheduled', triggeredBy: 'Ingestion Scheduler' }),
        adminBatch({ batchId: 'no-date', startedAt: undefined }),
    ];
    assert.deepEqual(batchesSince(batches, REQUESTED_AT).map(b => b.batchId), ['after', 'slightly-before']);
    assert.deepEqual(batchesSince(undefined, REQUESTED_AT), []);
});

test('waiting for a run: no batch yet is "waiting", and after the waiting time it says nothing new was saved', () => {
    assert.deepEqual(summariseRun([]), { text: 'Ingestion queued. Waiting for the run to finish…', tone: 'neutral' });
    const slow = summariseRun([], { waitedMs: 15000 });
    assert.match(slow.text, /No new transactions have been saved yet/);
    assert.match(slow.text, /already been ingested/, 'it explains why nothing may show up');
    assert.match(slow.text, /stop automatically after 90 seconds/, 'and says when it will end');
    assert.equal(summariseRun([], { waitedMs: 14000 }).text, 'Ingestion queued. Waiting for the run to finish…');
    assert.match(summariseRun([adminBatch()], { waitedMs: 60000 }).text, /^Run finished/, 'batches always win over the waiting message');
    const done = summariseRun([], { timedOut: true });
    assert.equal(done.tone, 'neutral');
    assert.match(done.text, /No new batch was saved/);
    assert.match(done.text, /already ingested/);
    assert.match(done.text, /check that the ingestion is running/, 'it does not claim the run happened');
});

test('a finished run is described with its batches, accepted and rejected records, and the worst outcome decides the tone', () => {
    const clean = summariseRun([adminBatch()]);
    assert.equal(clean.text, 'Run finished: 1 new batch · 39 records accepted · 0 rejected.');
    assert.equal(clean.tone, 'signal');

    const rejected = summariseRun([adminBatch({ status: 'Partially Successful', accepted: 27, rejected: 2 }), adminBatch({ accepted: 31 })]);
    assert.equal(rejected.text, 'Run finished: 2 new batches · 58 records accepted · 2 rejected · 1 partially successful.');
    assert.equal(rejected.tone, 'amber');

    const failed = summariseRun([adminBatch({ status: 'Failed', accepted: 0, rejected: 0 }), adminBatch({ accepted: 1 })]);
    assert.match(failed.text, /1 failed/);
    assert.match(failed.text, /1 record accepted/);
    assert.equal(failed.tone, 'danger');
});
