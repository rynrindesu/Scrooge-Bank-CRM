import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as auth from '../src/api/users.js';
import { listClients, getClient, createClient } from '../src/api/clients.js';

let calls;
const tokens = { accessToken: 'agent-token', refreshToken: 'refresh-token', expiresIn: 900, user: { userId: 'agent-a' } };
function stubFetch(result) {
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => result };
    };
}
async function signIn(session = tokens) {
    const saved = JSON.stringify({ state: 'test-state', verifier: 'test-verifier', createdAt: Date.now() });
    globalThis.sessionStorage = { getItem: () => saved, removeItem: () => {} };
    globalThis.location = { pathname: '/auth/callback', search: '?code=test-code&state=test-state' };
    globalThis.history = { replaceState: () => {} };
    stubFetch(session);
    await auth.finishLogin();
    calls.length = 0;
}
beforeEach(() => { auth.clearSession(); calls = []; });

test('client list sends the existing Agent session and pagination to Client Service', async () => {
    await signIn();
    const page = { items: [{ clientId: 'id', fullName: 'Single Name' }], hasMore: true };
    stubFetch(page);
    assert.deepEqual(await listClients({ offset: 40 }), page);
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients?limit=20&offset=40');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].body, undefined);
});

test('profile IDs are encoded and nullable fields are returned without fabricated values', async () => {
    await signIn();
    const profile = { clientId: 'id', fullName: 'One Name', firstName: null, lastName: null };
    stubFetch(profile);
    assert.deepEqual(await getClient('id/with space'), profile);
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients/id%2Fwith%20space');
});

test('anonymous requests fail without a network call', async () => {
    stubFetch({});
    await assert.rejects(listClients(), { status: 401 });
    await assert.rejects(getClient('id'), { status: 401 });
    assert.equal(calls.length, 0);
});

test('expired tokens refresh through User Service before a client request', async () => {
    await signIn({ ...tokens, expiresIn: -1 });
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => url.endsWith('/refresh') ? { ...tokens, accessToken: 'rotated-token' } : { items: [] } };
    };
    await listClients();
    assert.equal(calls[0].url, 'http://localhost:3001/api/auth/refresh');
    assert.equal(calls[1].headers.Authorization, 'Bearer rotated-token');
    assert.match(calls[1].url, /^http:\/\/localhost:3002\//);
});

test('cancellation reaches fetch and already-aborted requests never start', async () => {
    await signIn();
    const controller = new AbortController();
    globalThis.fetch = async (_url, { signal }) => new Promise((resolve, reject) => {
        calls.push(signal);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const pending = listClients({ signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(calls[0].aborted, true);
    await assert.rejects(getClient('id', { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(calls.length, 1);
});

test('a late profile response is discarded after logout', async () => {
    await signIn();
    let resolveFetch;
    globalThis.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
    const pending = getClient('id');
    auth.clearSession();
    resolveFetch({ ok: true, json: async () => ({ fullName: 'Must not appear' }) });
    await assert.rejects(pending, { status: 401 });
});

test('backend errors retain their status and details', async () => {
    await signIn();
    const details = [{ field: 'clientId', issue: 'invalid' }];
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'VALIDATION_FAILED', message: 'Invalid ID', details } }) });
    await assert.rejects(getClient('id'), { status: 400, code: 'VALIDATION_FAILED', message: 'Invalid ID', details });
});

const created = { clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', documentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', verificationStatus: 'Verified' };
const file = new File(['specimen'], 'specimen.png', { type: 'image/png' });
test('creation sends multipart using the Agent token and the caller submission key', async () => {
    await signIn();
    stubFetch(created);
    const input = { fullName: 'Example', reviewed: true };
    assert.deepEqual(await createClient(input, file, 'test-key'), created);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.equal(calls[0].headers['Idempotency-Key'], 'test-key');
    assert.equal(calls[0].headers['Content-Type'], undefined);
    assert.ok(calls[0].body instanceof FormData);
    assert.deepEqual(JSON.parse(calls[0].body.get('payload')), input);
    assert.equal(calls[0].body.get('document').name, 'specimen.png');
});

test('creation rejects anonymous/cancelled requests without network access', async () => {
    stubFetch(created);
    await assert.rejects(createClient({}, file, 'key'), { status: 401 });
    assert.equal(calls.length, 0);
    await signIn();
    const controller = new AbortController(); controller.abort();
    await assert.rejects(createClient({}, file, 'key', { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(calls.length, 0);
});

test('creation refreshes an expired token and rejects a late response after logout', async () => {
    await signIn({ ...tokens, expiresIn: -1 });
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => url.endsWith('/refresh') ? { ...tokens, accessToken: 'new-token' } : created };
    };
    await createClient({}, file, 'key');
    assert.equal(calls[1].headers.Authorization, 'Bearer new-token');
    let resolveFetch;
    globalThis.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
    const pending = createClient({}, file, 'key');
    auth.clearSession();
    resolveFetch({ ok: true, json: async () => created });
    await assert.rejects(pending, { status: 401 });
});

test('creation preserves validation errors and does not accept malformed success responses', async () => {
    await signIn();
    const details = [{ field: 'expiryDate', issue: 'required' }];
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'VALIDATION_FAILED', message: 'Invalid', details } }) });
    await assert.rejects(createClient({}, file, 'key'), { status: 400, code: 'VALIDATION_FAILED', details });
    stubFetch({});
    await assert.rejects(createClient({}, file, 'key'), /could not be confirmed/);
});


test('creation without a file sends only payload and accepts a Pending result', async () => {
    await signIn();
    const pending = { ...created, documentId: null, verificationStatus: 'Pending' };
    stubFetch(pending);
    assert.deepEqual(await createClient({ reviewed: true }, null, 'key'), pending);
    assert.equal(calls[0].body.has('document'), false);
    assert.deepEqual([...calls[0].body.keys()], ['payload']);
    stubFetch(created);
    await assert.rejects(createClient({}, null, 'key'), /could not be confirmed/);
    stubFetch(pending);
    await assert.rejects(createClient({}, file, 'key'), /could not be confirmed/);
});
