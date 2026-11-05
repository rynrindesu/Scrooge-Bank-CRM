import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

let api, storage, calls, redirects, response;
const user = { userId: 'real-user', email: 'user@example.com', firstName: 'Test', lastName: 'User',
    role: 'Admin', isRootAdmin: true, status: 'Active', mfaEnabled: true, createdAt: '2026-10-09' };
const tokens = { accessToken: 'access-test', refreshToken: 'refresh-test', expiresIn: 900, user };

beforeEach(async () => {
    storage = new Map(); calls = []; redirects = [];
    globalThis.sessionStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
    };
    globalThis.location = { pathname: '/auth/callback', search: '?code=one-time-code&state=expected-state',
        assign: url => redirects.push(url) };
    globalThis.history = { replaceState: (_state, _title, path) => { location.pathname = path; location.search = ''; } };
    response = tokens;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options, body: options.body ? JSON.parse(options.body) : undefined });
        return { ok: true, json: async () => response };
    };
    api = await import(`../src/api/users.js?test=${crypto.randomUUID()}`);
});
function callbackState(overrides = {}) {
    storage.set('crm.oauth', JSON.stringify({ state: 'expected-state', verifier: 'test-verifier', createdAt: Date.now(), ...overrides }));
}

test('pending registration remains distinct from disabled in the UI store', () => {
    assert.equal(api.toExistingUi({ ...user, status: 'PendingRegistration' }).status, 'pending_setup');
    assert.equal(api.toExistingUi(user).status, 'active');
    assert.equal(api.toExistingUi({ ...user, status: 'Disabled' }).status, 'disabled');
});

test('login creates a matching PKCE challenge and redirects to the server-provided URL', async () => {
    response = { authorizationUrl: 'https://login.example.com/oauth2/authorize' };
    await api.login();
    const saved = JSON.parse(storage.get('crm.oauth'));
    assert.equal(calls[0].url, '/api/auth/login');
    assert.equal(calls[0].body.state, saved.state);
    assert.equal(calls[0].body.codeChallenge, createHash('sha256').update(saved.verifier).digest('base64url'));
    assert.equal(saved.verifier.length, 43);
    assert.deepEqual(redirects, [response.authorizationUrl]);
});

test('non-JSON API responses produce a configuration error instead of a JSON parse error', async () => {
    globalThis.fetch = async () => ({
        ok: true,
        headers: { get: () => 'text/html; charset=utf-8' },
        json: async () => ({})
    });
    await assert.rejects(api.login(), /API URL is not configured/);
});

test('duplicate callback effects exchange the code once and return the real user', async () => {
    callbackState();
    const first = api.finishLogin(), second = api.finishLogin();
    assert.equal(first, second);
    assert.deepEqual(await first, user);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, { code: 'one-time-code', codeVerifier: 'test-verifier' });
    assert.equal(location.search, '');
    assert.equal(storage.size, 0); // Neither token is saved in browser storage.
    await api.me();
    assert.equal(calls[1].headers.Authorization, 'Bearer access-test');
    assert.equal(api.toExistingUi(user).role, 'root_admin');
});

for (const [name, setup] of [
    ['missing state', () => {}],
    ['wrong state', () => callbackState({ state: 'different' })],
    ['expired state', () => callbackState({ createdAt: Date.now() - 601000 })],
    ['invalid saved state', () => storage.set('crm.oauth', '{invalid')],
    ['Cognito error', () => { callbackState(); location.search = '?state=expected-state&error=access_denied'; }]
]) {
    test(`${name} never exchanges a code`, async () => {
        setup();
        await assert.rejects(api.finishLogin());
        assert.equal(calls.length, 0);
        assert.equal(storage.size, 0);
        assert.equal(location.search, '');
    });
}

test('refresh shares token rotation, and logout revokes using the fresh bearer token', async () => {
    callbackState(); await api.finishLogin();
    response = { ...tokens, accessToken: 'new-access', refreshToken: 'new-refresh' };
    const first = api.refreshSession(), second = api.refreshSession();
    assert.equal(first, second);
    await first;
    assert.equal(calls[1].body.refreshToken, 'refresh-test');
    assert.ok(api.sessionRefreshDelay() > 800000);
    response = { logoutUrl: 'https://login.example.com/logout' };
    await api.logout();
    assert.equal(calls[2].url, '/api/auth/logout');
    assert.equal(calls[2].headers.Authorization, 'Bearer new-access');
    assert.deepEqual(redirects, [response.logoutUrl]);
    await assert.rejects(api.refreshSession(), /Sign in again/);
    await api.me();
    assert.equal(calls[3].headers.Authorization, undefined);
});

test('a rejected exchange never creates an authenticated session', async () => {
    callbackState();
    globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: { message: 'Account disabled' } }) });
    await assert.rejects(api.finishLogin(), /Account disabled/);
    await assert.rejects(api.refreshSession(), /Sign in again/);
});

test('Admin requests send the real session, pagination, creation key and disable reason', async () => {
    callbackState(); await api.finishLogin();
    response = { items: [], page: 2, pageSize: 20, totalItems: 0 };
    await api.listUsers('role=Admin&page=2&pageSize=20&status=Disabled');
    const input = { firstName: 'New', lastName: 'Admin', email: 'new@example.com', role: 'Admin' };
    response = { jobId: 'job-1', status: 'Pending' };
    assert.equal((await api.createUser(input, 'stable-request-key')).status, 'Pending');
    await api.operation('job-1');
    await api.updateUser('real-id', { firstName: 'Updated', lastName: 'Admin' });
    await api.disableUser('real-id', 'Left the team');
    assert.match(calls[1].url, /role=Admin&page=2&pageSize=20&status=Disabled$/);
    assert.equal(calls[2].headers['Idempotency-Key'], 'stable-request-key');
    assert.deepEqual(calls[2].body, input);
    assert.match(calls[3].url, /operations\/job-1$/);
    assert.deepEqual(calls[4].body, { firstName: 'Updated', lastName: 'Admin' });
    assert.deepEqual(calls[5].body, { reason: 'Left the team' });
    for (const call of calls.slice(1)) assert.equal(call.headers.Authorization, 'Bearer access-test');
});

test('API errors retain the code and field details needed for safe creation retries', async () => {
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'DUPLICATE', message: 'Email is already registered' } }) });
    await assert.rejects(api.createUser({}, 'same-key'), { status: 409, code: 'DUPLICATE', message: 'Email is already registered' });
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 'VALIDATION_FAILED', details: [{ field: 'reason', issue: 'required' }] } }) });
    await assert.rejects(api.disableUser('id', ''), error => error.code === 'VALIDATION_FAILED' && error.details[0].field === 'reason');
});

test('Agent management uses the same authenticated API with the Agent role', async () => {
    callbackState(); await api.finishLogin();
    const input = { firstName: 'New', lastName: 'Agent', email: 'agent@example.com', role: 'Agent' };
    response = { ...input, userId: 'real-agent' };
    await api.listUsers('role=Agent&page=1&pageSize=20');
    await api.createUser(input, 'agent-invitation-key');
    assert.match(calls[1].url, /role=Agent&page=1&pageSize=20$/);
    assert.deepEqual(calls[2].body, input);
    assert.equal(calls[2].headers['Idempotency-Key'], 'agent-invitation-key');
    assert.equal(calls[2].headers.Authorization, 'Bearer access-test');
});

test('listAllAgents reads every page, keeps the status filter and fails if any page fails', async () => {
    const everyone = Array.from({ length: 250 }, (_, index) => ({ userId: `agent-${index}` }));
    const serve = (url) => {
        const page = Number(new URL(url, 'https://crm.test').searchParams.get('page'));
        return { items: everyone.slice((page - 1) * 100, page * 100), page, pageSize: 100, totalItems: everyone.length };
    };
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => serve(url) };
    };
    assert.deepEqual(await api.listAllAgents(), everyone);
    assert.deepEqual(calls.map(call => new URL(call.url, 'https://crm.test').searchParams.get('page')), ['1', '2', '3']);
    assert.ok(calls.every(call => /role=Agent/.test(call.url) && /pageSize=100/.test(call.url) && !/status=/.test(call.url)));

    calls.length = 0;
    await api.listAllAgents('Active');
    assert.ok(calls.every(call => /status=Active/.test(call.url)));

    // An exact multiple of the page size must not request an extra page.
    calls.length = 0;
    everyone.length = 100;
    assert.equal((await api.listAllAgents()).length, 100);
    assert.equal(calls.length, 1);

    // A list that shrinks mid-read stops at the empty page rather than looping.
    calls.length = 0;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        return { ok: true, json: async () => ({ items: [], totalItems: 500 }) };
    };
    assert.deepEqual(await api.listAllAgents(), []);
    assert.equal(calls.length, 1);

    // A partial list would look complete, so a failed later page rejects the whole read.
    globalThis.fetch = async (url) => {
        if (/page=2/.test(url)) return { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR' } }) };
        return { ok: true, json: async () => ({ items: [{ userId: 'first' }], totalItems: 2 }) };
    };
    await assert.rejects(api.listAllAgents());
});

test('audit requests use the shared endpoint, real session, filters and page-number metadata', async () => {
    callbackState(); await api.finishLogin();
    response = { items: [], page: 2, pageSize: 20, totalItems: 21 };
    assert.deepEqual(await api.listAudit('crudAction=Update&agentId=system%3Aimport&page=2&pageSize=20'), response);
    assert.equal(calls[1].url, '/api/users/audit-logs?crudAction=Update&agentId=system%3Aimport&page=2&pageSize=20');
    assert.equal(calls[1].headers.Authorization, 'Bearer access-test');
});

test('self profile updates use the authenticated /me endpoint', async () => {
    callbackState(); await api.finishLogin();
    response = { ...user, firstName: 'Updated' };
    assert.equal((await api.updateMe({ firstName: 'Updated', lastName: 'User' })).firstName, 'Updated');
    assert.equal(calls[1].url, '/api/users/me');
    assert.equal(calls[1].method, 'PUT');
    assert.equal(calls[1].headers.Authorization, 'Bearer access-test');
    assert.deepEqual(calls[1].body, { firstName: 'Updated', lastName: 'User' });
});

test('password change waits for refresh, then clears both tokens without persisting passwords', async () => {
    callbackState(); await api.finishLogin();
    let finishRefresh;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, ...options });
        if (url.endsWith('/refresh')) return new Promise(resolve => { finishRefresh = resolve; });
        return { ok: true, json: async () => ({ logoutUrl: 'https://login.example.com/logout' }) };
    };
    const refresh = api.refreshSession();
    const change = api.changePassword('OldSecret!123', 'NewSecret!123');
    assert.equal(calls.length, 2); // No password call until the in-flight refresh ends.
    finishRefresh({ ok: true, json: async () => ({ ...tokens, accessToken: 'rotated-access' }) });
    await refresh;
    assert.equal((await change).logoutUrl, 'https://login.example.com/logout');
    assert.equal(calls[2].headers.Authorization, 'Bearer rotated-access');
    assert.deepEqual(JSON.parse(calls[2].body), { currentPassword: 'OldSecret!123', newPassword: 'NewSecret!123' });
    assert.equal(storage.size, 0);
    await assert.rejects(api.refreshSession(), /Sign in again/);
    await api.me();
    assert.equal(calls[3].headers.Authorization, undefined);
});

test('a late refresh cannot restore a cleared session', async () => {
    callbackState(); await api.finishLogin();
    let finishRefresh;
    globalThis.fetch = async () => new Promise(resolve => { finishRefresh = resolve; });
    const pending = api.refreshSession();
    api.clearSession();
    finishRefresh({ ok: true, json: async () => tokens });
    await assert.rejects(pending, /Sign in again/);
    await assert.rejects(api.refreshSession(), /Sign in again/);
});

test('a rejected password policy leaves the session available for correction', async () => {
    callbackState(); await api.finishLogin();
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Password policy' } }) });
    await assert.rejects(api.changePassword('OldSecret!123', 'weak'), { status: 400 });
    globalThis.fetch = async (_url, options) => {
        assert.equal(options.headers.Authorization, 'Bearer access-test');
        return { ok: true, json: async () => user };
    };
    assert.deepEqual(await api.me(), user);
    assert.equal(storage.size, 0);
});

test('concurrent profile loads share one request, while a later visit reads again', async () => {
    callbackState(); await api.finishLogin(); calls = [];
    let finish;
    globalThis.fetch = (url, options) => {
        calls.push({ url, ...options });
        return new Promise(resolve => { finish = resolve; });
    };
    const first = api.me(), repeatedEffect = api.me();
    assert.equal(first, repeatedEffect);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers.Authorization, 'Bearer access-test');
    finish({ ok: true, json: async () => user });
    assert.deepEqual(await first, user);
    const nextVisit = api.me();
    assert.notEqual(nextVisit, first);
    assert.equal(calls.length, 2);
    finish({ ok: true, json: async () => ({ ...user, firstName: 'Fresh' }) });
    assert.equal((await nextVisit).firstName, 'Fresh');
});

test('directory reads share only identical in-flight queries and never completed results', async () => {
    const finishes = new Map();
    globalThis.fetch = (url, options) => {
        calls.push({ url, ...options });
        return new Promise(resolve => { finishes.set(url, resolve); });
    };
    const agents = api.listUsers('role=Agent&pageSize=100');
    assert.equal(api.listUsers('role=Agent&pageSize=100'), agents);
    const admins = api.listUsers('role=Admin&pageSize=100');
    const pageTwo = api.listUsers('role=Agent&pageSize=100&page=2');
    assert.equal(calls.length, 3);
    for (const [url, finish] of finishes) finish({ ok: true, json: async () => ({ url, items: [] }) });
    assert.deepEqual((await Promise.all([agents, admins, pageTwo])).map(result => result.url), calls.map(call => call.url));
    const nextVisit = api.listUsers('role=Agent&pageSize=100');
    assert.equal(calls.length, 4);
    finishes.get('/api/users?role=Agent&pageSize=100')({ ok: true, json: async () => ({ items: [] }) });
    await nextVisit;
});

test('a failed shared read reaches both consumers and a retry sends a new request', async () => {
    let finish;
    globalThis.fetch = (url, options) => {
        calls.push({ url, ...options });
        return new Promise(resolve => { finish = resolve; });
    };
    const first = api.me(), second = api.me();
    const failed = Promise.allSettled([first, second]);
    finish({ ok: false, status: 503, json: async () => ({ error: { message: 'Unavailable' } }) });
    assert.ok((await failed).every(result => result.status === 'rejected' && result.reason.status === 503));
    assert.equal(calls.length, 1);
    const retry = api.me();
    assert.equal(calls.length, 2);
    finish({ ok: true, json: async () => user });
    assert.deepEqual(await retry, user);
});

test('a session change discards old reads without letting their cleanup remove the new session request', async () => {
    callbackState(); await api.finishLogin(); calls = [];
    const finishes = [];
    globalThis.fetch = (url, options) => {
        calls.push({ url, ...options });
        return new Promise(resolve => finishes.push(resolve));
    };
    const oldRead = api.me();
    api.clearSession();
    const newRead = api.me();
    assert.notEqual(oldRead, newRead);
    assert.equal(calls.length, 2);
    const oldRejected = assert.rejects(oldRead, { status: 401 });
    finishes[0]({ ok: true, json: async () => user });
    await oldRejected;
    assert.equal(api.me(), newRead);
    assert.equal(calls.length, 2);
    finishes[1]({ ok: true, json: async () => ({ ...user, userId: 'new-user' }) });
    assert.equal((await newRead).userId, 'new-user');
});

test('a successful user update prevents new reads sharing an older in-flight response', async () => {
    const finishes = [];
    globalThis.fetch = (url, options) => {
        calls.push({ url, ...options });
        if (options.method === 'PUT') return Promise.resolve({ ok: true, json: async () => ({ ...user, firstName: 'Updated' }) });
        return new Promise(resolve => finishes.push(resolve));
    };
    const oldRead = api.me();
    await api.updateMe({ firstName: 'Updated', lastName: 'User' });
    const freshRead = api.me();
    assert.notEqual(oldRead, freshRead);
    assert.equal(calls.length, 3);
    finishes[0]({ ok: true, json: async () => user });
    await oldRead;
    assert.equal(api.me(), freshRead);
    finishes[1]({ ok: true, json: async () => ({ ...user, firstName: 'Updated' }) });
    assert.equal((await freshRead).firstName, 'Updated');
});
