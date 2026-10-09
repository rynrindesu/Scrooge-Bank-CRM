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

test('login creates a matching PKCE challenge and redirects to the server-provided URL', async () => {
    response = { authorizationUrl: 'https://login.example.com/oauth2/authorize' };
    await api.login();
    const saved = JSON.parse(storage.get('crm.oauth'));
    assert.equal(calls[0].url, 'http://localhost:3001/api/auth/login');
    assert.equal(calls[0].body.state, saved.state);
    assert.equal(calls[0].body.codeChallenge, createHash('sha256').update(saved.verifier).digest('base64url'));
    assert.equal(saved.verifier.length, 43);
    assert.deepEqual(redirects, [response.authorizationUrl]);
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
    assert.equal(calls[2].url, 'http://localhost:3001/api/auth/logout');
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
