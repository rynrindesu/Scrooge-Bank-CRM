import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as auth from '../src/api/users.js';
import { listClients, listAdminClients, listClientAudit, getClient, updateClient, deactivateClient, reactivateClient, createClient, createAccount, listAccounts, closeAccount } from '../src/api/clients.js';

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
    const page = { items: [{ clientId: 'id', fullName: 'Single Name' }], page: 3, pageSize: 10, totalItems: 21 };
    stubFetch(page);
    assert.deepEqual(await listClients({ page: 3, pageSize: 10 }), page);
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients?page=3&pageSize=10');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].body, undefined);
});

test('client list defaults to page 1 and 20 items', async () => {
    await signIn();
    const page = { items: [], page: 1, pageSize: 20, totalItems: 0 };
    stubFetch(page);
    assert.deepEqual(await listClients(), page);
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients?page=1&pageSize=20');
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
    assert.equal(calls[0].url, '/api/auth/refresh');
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


test('creation requires a document before sending and rejects Pending success responses', async () => {
    await signIn();
    stubFetch(created);
    await assert.rejects(createClient({ reviewed: true }, null, 'key'), /Select an identity document/);
    assert.equal(calls.length, 0);
    stubFetch({ ...created, documentId: null, verificationStatus: 'Pending' });
    await assert.rejects(createClient({}, file, 'key'), /could not be confirmed/);
});

const accountInput = { type: 'Savings', currency: 'SGD', branchId: 'BR-012', initialDeposit: '1500.00' };
const accountResult = { ...accountInput, clientId: created.clientId, accountId: created.documentId,
    status: 'Active', openedAt: '2026-10-14T00:00:00.000Z' };
test('account creation sends authenticated JSON with retry key and validates the response', async () => {
    await signIn();
    stubFetch(accountResult);
    assert.deepEqual(await createAccount(created.clientId, accountInput, 'account-key'), accountResult);
    assert.equal(calls[0].url, `http://localhost:3002/api/clients/${created.clientId}/accounts`);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.equal(calls[0].headers['Idempotency-Key'], 'account-key');
    assert.equal(calls[0].headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].body), accountInput);
    for (const result of [{}, { ...accountResult, clientId: 'other' }, { ...accountResult, status: 'Pending' }]) {
        stubFetch(result);
        await assert.rejects(createAccount(created.clientId, accountInput, 'key'), /could not be confirmed/);
    }
});
test('account API enforces session, refresh, cancellation and late-response rejection', async () => {
    stubFetch(accountResult);
    await assert.rejects(createAccount(created.clientId, accountInput, 'key'), { status: 401 });
    await assert.rejects(listAccounts(created.clientId), { status: 401 });
    assert.equal(calls.length, 0);
    await signIn({ ...tokens, expiresIn: -1 });
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => url.endsWith('/refresh') ? { ...tokens, accessToken: 'new-account-token' } : accountResult };
    };
    await createAccount(created.clientId, accountInput, 'key');
    assert.equal(calls[1].headers.Authorization, 'Bearer new-account-token');
    const controller = new AbortController(); controller.abort();
    await assert.rejects(createAccount(created.clientId, accountInput, 'key', { signal: controller.signal }), { name: 'AbortError' });
    let resolveFetch;
    globalThis.fetch = () => new Promise(resolve => { resolveFetch = resolve; });
    const pending = createAccount(created.clientId, accountInput, 'key');
    auth.clearSession();
    resolveFetch({ ok: true, json: async () => accountResult });
    await assert.rejects(pending, { status: 401 });
});
test('account listing encodes IDs and account creation preserves state errors', async () => {
    await signIn();
    stubFetch({ items: [accountResult] });
    assert.deepEqual(await listAccounts('id/space here'), { items: [accountResult] });
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients/id%2Fspace%20here/accounts');
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'INVALID_STATE', message: 'Verify the client before opening an account.' } }) });
    await assert.rejects(createAccount(created.clientId, accountInput, 'key'), { status: 409, code: 'INVALID_STATE' });
});
test('client update sends only the given changes with PUT and surfaces API errors', async () => {
    await signIn();
    stubFetch({ clientId: 'id', city: 'Jurong' });
    assert.deepEqual(await updateClient('id/space', { city: 'Jurong' }), { clientId: 'id', city: 'Jurong' });
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients/id%2Fspace');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body, JSON.stringify({ city: 'Jurong' }));
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    assert.equal(calls[0].headers['Idempotency-Key'], undefined);
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', details: [{ field: 'email', issue: 'Enter a valid email address.' }] } }) });
    await assert.rejects(updateClient('id', { email: 'x' }), { status: 400, code: 'VALIDATION_FAILED', details: [{ field: 'email', issue: 'Enter a valid email address.' }] });
    auth.clearSession();
    await assert.rejects(updateClient('id', { city: 'Jurong' }), { status: 401 });
});
test('client deactivation sends the reason with PUT to the deactivate route', async () => {
    await signIn();
    stubFetch({ clientId: 'id', status: 'Deactivated', deactivationReason: 'Moved' });
    assert.equal((await deactivateClient('id/x', 'Moved')).status, 'Deactivated');
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients/id%2Fx/deactivate');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body, JSON.stringify({ reason: 'Moved' }));
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'INVALID_STATE', message: 'This client is already deactivated.' } }) });
    await assert.rejects(deactivateClient('id', 'Again'), { status: 409, code: 'INVALID_STATE', message: 'This client is already deactivated.' });
});
test('client reactivation sends the reason, and the agent only when one is chosen', async () => {
    await signIn();
    stubFetch({ clientId: 'id', status: 'Active', deactivationReason: null });
    assert.equal((await reactivateClient('id/x', 'Returned')).status, 'Active');
    assert.equal(calls[0].url, 'http://localhost:3002/api/clients/id%2Fx/reactivate');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body, JSON.stringify({ reason: 'Returned' }));
    await reactivateClient('id', 'Returned', 'agent-b');
    assert.equal(calls[1].body, JSON.stringify({ reason: 'Returned', assignedAgentId: 'agent-b' }));
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'INVALID_STATE', message: 'This client is already active.' } }) });
    await assert.rejects(reactivateClient('id', 'Again'), { status: 409, code: 'INVALID_STATE', message: 'This client is already active.' });
});
test('account creation must confirm the initial deposit that was sent', async () => {
    await signIn();
    stubFetch({ ...accountResult, initialDeposit: '0.00' });
    await assert.rejects(createAccount(created.clientId, accountInput, 'key'), /could not be confirmed/);
});
test('account closure sends the reason with PUT and keeps 409 and 503 distinguishable', async () => {
    await signIn();
    stubFetch({ ...accountResult, status: 'Closed', closureReason: 'Client request' });
    assert.equal((await closeAccount('acc/1', 'Client request')).status, 'Closed');
    assert.equal(calls[0].url, 'http://localhost:3002/api/accounts/acc%2F1/close');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].body, JSON.stringify({ reason: 'Client request' }));
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'INVALID_STATE', message: 'The account balance must be zero before it can be closed.' } }) });
    await assert.rejects(closeAccount('acc', 'x'), { status: 409, message: 'The account balance must be zero before it can be closed.' });
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Service unavailable' } }) });
    await assert.rejects(closeAccount('acc', 'x'), { status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
});
test('the admin list sends page, pageSize and status only when a status is chosen', async () => {
    await signIn();
    const page = { items: [], page: 2, pageSize: 20, totalItems: 21 };
    stubFetch(page);
    assert.deepEqual(await listAdminClients({ page: 2, status: 'Deactivated' }), page);
    assert.equal(calls[0].url, 'http://localhost:3002/api/admin/clients?page=2&pageSize=20&status=Deactivated');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
    await listAdminClients();
    assert.equal(calls[1].url, 'http://localhost:3002/api/admin/clients?page=1&pageSize=20');
    await listAdminClients({ status: '' });
    assert.equal(calls[2].url, 'http://localhost:3002/api/admin/clients?page=1&pageSize=20', 'All sends no status');
    await listAdminClients({ assignedAgentId: 'agent-b', search: '  Tan Ah@ ' });
    assert.equal(calls[3].url, 'http://localhost:3002/api/admin/clients?page=1&pageSize=20&assignedAgentId=agent-b&search=Tan+Ah%40');
    await listAdminClients({ assignedAgentId: '', search: '   ' });
    assert.equal(calls[4].url, 'http://localhost:3002/api/admin/clients?page=1&pageSize=20', 'blank filters are not sent');
});

test('the client audit trail is read from Client Service with the Admin session (IDT-125)', async () => {
    await signIn();
    const page = { items: [], page: 1, pageSize: 20, totalItems: 0 };
    stubFetch(page);
    assert.deepEqual(await listClientAudit('page=1&pageSize=20&crudAction=Read'), page);
    assert.equal(calls[0].url, 'http://localhost:3002/api/admin/clients/audit-logs?page=1&pageSize=20&crudAction=Read');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].headers.Authorization, 'Bearer agent-token');
});
