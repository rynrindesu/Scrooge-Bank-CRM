import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as auth from '../src/api/users.js';
import {
    checkDocumentFile, startOnboardingJob, uploadDocument, getOnboardingJob, listPendingJobs, waitForExtraction,
    confirmOnboardingJob, discardOnboardingJob, getDocumentLink, listOnboardingAudit,
} from '../src/api/onboarding.js';

let calls;
const tokens = { accessToken: 'agent-token', refreshToken: 'refresh-token', expiresIn: 900, user: { userId: 'agent-a' } };
const JOB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const UPLOAD_URL = `https://crm-client-documents-1.s3.ap-southeast-1.amazonaws.com/onboarding/${JOB_ID}/document?X-Amz-Signature=abc`;

/** Answers each fetch with the next result in `results` (the last one repeats). */
function stubFetch(...results) {
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        const result = results.length > 1 ? results.shift() : results[0];
        return { ok: result?.ok ?? true, status: result?.status ?? 200, json: async () => result };
    };
}
async function signIn() {
    const saved = JSON.stringify({ state: 'test-state', verifier: 'test-verifier', createdAt: Date.now() });
    globalThis.sessionStorage = { getItem: () => saved, removeItem: () => {} };
    globalThis.location = { pathname: '/auth/callback', search: '?code=test-code&state=test-state' };
    globalThis.history = { replaceState: () => {} };
    stubFetch(tokens);
    await auth.finishLogin();
    calls.length = 0;
}
const file = (type = 'image/png', size = 1000) => ({ type, size, name: 'id.png' });
beforeEach(() => { auth.clearSession(); calls = []; });

test('starting a job posts docType and manualFields with the agent session', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'Open', uploadUrl: UPLOAD_URL });
    const job = await startOnboardingJob({ docType: 'NRIC' });
    assert.equal(job.uploadUrl, UPLOAD_URL);
    assert.equal(calls[0].url, 'http://localhost:3000/api/onboarding/jobs');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.deepEqual(JSON.parse(calls[0].body), { docType: 'NRIC', manualFields: {} });
});

test('includeBack asks for a second upload URL for the back of the NRIC', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'Open', uploadUrl: UPLOAD_URL, backUploadUrl: `${UPLOAD_URL}-back` });
    const job = await startOnboardingJob({ docType: 'NRIC', includeBack: true });
    assert.equal(job.backUploadUrl, `${UPLOAD_URL}-back`);
    assert.deepEqual(JSON.parse(calls[0].body), { docType: 'NRIC', manualFields: {}, includeBack: true });
    stubFetch({ jobId: JOB_ID, status: 'Open', uploadUrl: UPLOAD_URL });
    await assert.rejects(startOnboardingJob({ docType: 'NRIC', includeBack: true }), /could not be started/);
});

test('a start response without an upload URL is treated as a failure', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'Open' });
    await assert.rejects(startOnboardingJob({ docType: 'NRIC' }), /could not be started/);
});

test('the upload is a plain PUT to the presigned URL, with no token', async () => {
    await signIn();
    stubFetch({});
    const document = file('image/jpeg');
    await uploadDocument(UPLOAD_URL, document);
    assert.equal(calls[0].url, UPLOAD_URL);
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body, document);
    assert.deepEqual(calls[0].headers, { 'Content-Type': 'image/jpeg' });
});

test('a rejected upload (e.g. an expired URL) tells the agent to start again', async () => {
    stubFetch({ ok: false, status: 403 });
    await assert.rejects(uploadDocument(UPLOAD_URL, file()), /Start a new onboarding job/);
});

for (const [name, document, message] of [
    ['no file', undefined, /Select an identity document/],
    ['a Word file', file('application/msword'), /JPEG, PNG or single-page PDF/],
    ['an empty file', file('image/png', 0), /empty/],
    ['a file over 5 MB', file('application/pdf', 5 * 1024 * 1024 + 1), /5 MB or smaller/],
]) {
    test(`${name} is refused before anything is sent`, () => {
        calls = [];
        assert.throws(() => checkDocumentFile(document), message);
        assert.equal(calls.length, 0);
    });
}

test('reading one job and the pending list use the Documents API paths', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'ManualReview' });
    await getOnboardingJob(JOB_ID);
    await listPendingJobs({ page: 2, pageSize: 10 });
    assert.equal(calls[0].url, `http://localhost:3000/api/onboarding/jobs/${JOB_ID}`);
    assert.equal(calls[1].url,
        'http://localhost:3000/api/onboarding/jobs?status=ManualReview%2CExtractionReady&page=2&pageSize=10');
});

test('waiting polls until extraction finishes and reports each status', async () => {
    await signIn();
    stubFetch({ status: 'Open' }, { status: 'ExtractionPending' }, { status: 'ExtractionReady', overallConfidence: 94 });
    const seen = [];
    const sleeps = [];
    const job = await waitForExtraction(JOB_ID, {
        intervalMs: 10, onStatus: (s) => seen.push(s), sleep: async (ms) => { sleeps.push(ms); },
    });
    assert.equal(job.status, 'ExtractionReady');
    assert.deepEqual(seen, ['Open', 'ExtractionPending', 'ExtractionReady']);
    assert.deepEqual(sleeps, [10, 10]);
});

test('waiting gives up at the timeout and returns the job still in progress', async () => {
    await signIn();
    stubFetch({ status: 'ExtractionPending' });
    const job = await waitForExtraction(JOB_ID, { intervalMs: 10, timeoutMs: 5, sleep: async () => {} });
    assert.equal(job.status, 'ExtractionPending');
    assert.equal(calls.length, 1);
});

test('confirming posts the reviewed fields to the job\'s confirm endpoint', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'Confirmed', clientId: 'client-1' });
    const fields = { fullName: 'TAN WEI MING', email: 'tan@example.test' };
    const job = await confirmOnboardingJob(JOB_ID, fields);
    assert.equal(job.clientId, 'client-1');
    assert.equal(calls[0].url, `http://localhost:3000/api/onboarding/jobs/${JOB_ID}/confirm`);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.deepEqual(JSON.parse(calls[0].body), { fields });
});

test('a rejected confirm surfaces the API error and its field details', async () => {
    await signIn();
    stubFetch({ ok: false, status: 400, error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.',
        details: [{ field: 'postalCode', issue: 'Enter a valid postal code for this country.' }] } });
    await assert.rejects(confirmOnboardingJob(JOB_ID, {}), (error) => {
        assert.equal(error.status, 400);
        assert.deepEqual(error.details, [{ field: 'postalCode', issue: 'Enter a valid postal code for this country.' }]);
        return true;
    });
});

test('discarding PUTs the reason', async () => {
    await signIn();
    stubFetch({ jobId: JOB_ID, status: 'Discarded', discardedReason: 'Wrong document' });
    const job = await discardOnboardingJob(JOB_ID, 'Wrong document');
    assert.equal(job.status, 'Discarded');
    assert.equal(calls[0].url, `http://localhost:3000/api/onboarding/jobs/${JOB_ID}/discard`);
    assert.equal(calls[0].method, 'PUT');
    assert.deepEqual(JSON.parse(calls[0].body), { reason: 'Wrong document' });
});

test('the document link is requested for the job with the agent session', async () => {
    await signIn();
    stubFetch({ url: 'https://s3.example.test/onboarding/x/document?sig', expiresAt: '2026-10-20T00:05:00Z' });
    const link = await getDocumentLink(JOB_ID);
    assert.equal(link.url, 'https://s3.example.test/onboarding/x/document?sig');
    assert.equal(calls[0].url, `http://localhost:3000/api/onboarding/jobs/${JOB_ID}/document`);
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    await getDocumentLink(JOB_ID, { side: 'back' });
    assert.equal(calls[1].url, `http://localhost:3000/api/onboarding/jobs/${JOB_ID}/document?side=back`);
});

test('the onboarding audit trail is read from the Documents API with the session (IDT-125)', async () => {
    await signIn();
    const page = { items: [], page: 2, pageSize: 20, totalItems: 21 };
    stubFetch(page);
    assert.deepEqual(await listOnboardingAudit('page=2&pageSize=20&crudAction=Read'), page);
    assert.equal(calls[0].url, 'http://localhost:3000/api/onboarding/audit-logs?page=2&pageSize=20&crudAction=Read');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
});
