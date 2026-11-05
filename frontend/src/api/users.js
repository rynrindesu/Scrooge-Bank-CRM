// Authentication, Admin Management and Agent Management use these real API calls.
// Access/refresh tokens remain in memory; reload requires sign-in again.
import { transactionsCache } from './transactions-cache.js';
const base = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
// Allow the 40 s DB acquisition and 50 s user-status lookup to finish before the 120 s ALB timeout.
const REQUEST_TIMEOUT_MS = 55000;
let accessToken = null;
let refreshToken = null;
let expiresAt = 0;
let callbackPromise = null;
let refreshPromise = null;
let sessionVersion = 0;
// Share only concurrent profile/directory reads, including StrictMode's repeated
// effects. Settled responses are not cached: a later visit must be audited again.
const pendingUserReads = new Map();
export function clearSession() {
    sessionVersion += 1;
    accessToken = null;
    refreshToken = null;
    expiresAt = 0;
    callbackPromise = null;
    pendingUserReads.clear();
    transactionsCache.clear(); // cached transaction data belongs to the session that read it
}
function saveSession(result) {
    accessToken = result.accessToken;
    refreshToken = result.refreshToken || refreshToken;
    expiresAt = Date.now() + result.expiresIn * 1000;
}
export const sessionRefreshDelay = () => Math.max(1000, expiresAt - Date.now() - 60000);
async function request(
    path,
    method = 'GET',
    body,
    extraHeaders = {},
    options = {}
) {
    // 1. Choose the backend address.
    let baseUrl = base;

    if (options.baseUrl !== undefined) {
        baseUrl = options.baseUrl;
    }

    const url = `${baseUrl}${path}`;

    // 2. Set up cancellation.
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let requestSignal = timeout;

    if (options.signal) {
        requestSignal = AbortSignal.any([
            options.signal,
            timeout
        ]);
    }

    // 3. Prepare the default headers.
    const defaultHeaders = {};

    if (body !== undefined) {
        defaultHeaders['Content-Type'] = 'application/json';
    }

    if (accessToken) {
        defaultHeaders.Authorization = `Bearer ${accessToken}`;
    }

    // Extra headers can override the defaults.
    const headers = {
        ...defaultHeaders,
        ...extraHeaders
    };

    // 4. Prepare the request.
    const requestOptions = {
        method: method,
        headers: headers,
        signal: requestSignal
    };

    if (body !== undefined) {
        requestOptions.body = JSON.stringify(body);
    }

    // 5. Send the request and read the response.
    const response = await fetch(url, requestOptions);
    const contentType = response.headers?.get?.('content-type') || '';
    if (contentType && !contentType.toLowerCase().includes('application/json')) {
        const error = new Error(response.ok
            ? 'The API URL is not configured or returned the frontend page. Set VITE_API_URL to the backend URL and rebuild.'
            : `The API returned an unexpected ${response.status} response.`);
        error.status = response.status;
        throw error;
    }
    const result = await response.json();

    // 6. Throw an error if the backend rejected the request.
    if (!response.ok) {
        let message = 'Request failed';

        if (result.error && result.error.message) {
            message = result.error.message;
        }

        const error = new Error(message);
        error.status = response.status;

        if (result.error) {
            error.code = result.error.code;
            error.details = result.error.details;
        }

        throw error;
    }

    if (method !== 'GET' && path.startsWith('/api/users')) pendingUserReads.clear();
    return result;
}

function readUserResource(path) {
    const existing = pendingUserReads.get(path);
    if (existing) return existing;
    const version = sessionVersion;
    const pending = request(path).then(result => {
        if (version !== sessionVersion) {
            throw Object.assign(new Error('Your session has ended. Sign in again.'), { status: 401 });
        }
        return result;
    }).finally(() => {
        // A cleared session or completed write may already have started a new read.
        if (pendingUserReads.get(path) === pending) pendingUserReads.delete(path);
    });
    pendingUserReads.set(path, pending);
    return pending;
}

export async function authenticatedGet(
    baseUrl,
    path,
    { signal } = {}
) {
    const version = sessionVersion;

    signal?.throwIfAborted();

    // Wait if another part of the app is already refreshing the token.
    if (refreshPromise) {
        await refreshPromise;
    }

    if (!accessToken) {
        throw Object.assign(
            new Error('Sign in again to view clients.'),
            { status: 401 }
        );
    }

    // Reuse the existing refresh flow when the token has expired.
    if (Date.now() >= expiresAt) {
        await refreshSession();
    }

    signal?.throwIfAborted();

    if (version !== sessionVersion) {
        throw Object.assign(
            new Error('Your session has ended. Sign in again.'),
            { status: 401 }
        );
    }

    const result = await request(
        path,
        'GET',
        undefined,
        {},
        { baseUrl, signal }
    );

    // Discard a response that arrives after the session was cleared.
    if (version !== sessionVersion) {
        throw Object.assign(
            new Error('Your session has ended. Sign in again.'),
            { status: 401 }
        );
    }

    return result;
}
// JSON mutations to another service reuse the in-memory session and refresh flow.
async function authenticatedJson(baseUrl, path, method, body, headers, signal) {
    const version = sessionVersion;
    signal?.throwIfAborted();
    if (refreshPromise) await refreshPromise;
    if (!accessToken) throw Object.assign(new Error('Sign in again to continue.'), { status: 401 });
    if (Date.now() >= expiresAt) await refreshSession();
    signal?.throwIfAborted();
    if (version !== sessionVersion) throw Object.assign(new Error('Your session has ended. Sign in again.'), { status: 401 });
    const result = await request(path, method, body, headers, { baseUrl, signal });
    if (version !== sessionVersion) throw Object.assign(new Error('Your session has ended. Sign in again.'), { status: 401 });
    return result;
}
export function authenticatedPost(baseUrl, path, body, key, { signal } = {}) {
    return authenticatedJson(baseUrl, path, 'POST', body, { 'Idempotency-Key': key }, signal);
}
export function authenticatedPut(baseUrl, path, body, { signal } = {}) {
    return authenticatedJson(baseUrl, path, 'PUT', body, {}, signal);
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// File requests use FormData; preserve the existing JSON request() helper above.
export async function authenticatedUpload(baseUrl, path, form, key, { signal } = {}) {
    const version = sessionVersion;
    signal?.throwIfAborted();
    if (refreshPromise) await refreshPromise;
    if (!accessToken) throw Object.assign(new Error('Sign in again to create a client.'), { status: 401 });
    if (Date.now() >= expiresAt) await refreshSession();
    signal?.throwIfAborted();
    if (version !== sessionVersion) throw Object.assign(new Error('Your session has ended. Sign in again.'), { status: 401 });

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        // The browser supplies the multipart Content-Type and boundary.
        headers: { Authorization: `Bearer ${accessToken}`, 'Idempotency-Key': key },
        body: form,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    const contentType = response.headers?.get?.('content-type') || '';
    if (contentType && !contentType.toLowerCase().includes('application/json')) {
        const error = new Error(response.ok
            ? 'The API URL is not configured or returned the frontend page. Set VITE_API_URL to the backend URL and rebuild.'
            : `The API returned an unexpected ${response.status} response.`);
        error.status = response.status;
        throw error;
    }
    const result = await response.json();
    if (version !== sessionVersion) throw Object.assign(new Error('Your session has ended. Sign in again.'), { status: 401 });
    if (!response.ok) {
        throw Object.assign(new Error(result.error?.message || 'Client creation failed.'), {
            status: response.status, code: result.error?.code, details: result.error?.details
        });
    }
    return result;
}

export async function login() {
    callbackPromise = null;
    const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
    const state = b64(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    sessionStorage.setItem('crm.oauth', JSON.stringify({ verifier, state, createdAt: Date.now() }));
    const result = await request('/api/auth/login', 'POST', { state, codeChallenge: challenge });
    location.assign(result.authorizationUrl);
}
// React StrictMode may run the callback effect twice; share one exchange.
export function finishLogin() {
    callbackPromise ||= exchangeLogin();
    return callbackPromise;
}
async function exchangeLogin() {
    const params = new URLSearchParams(location.search);
    const raw = sessionStorage.getItem('crm.oauth');
    sessionStorage.removeItem('crm.oauth');
    history.replaceState({}, '', location.pathname); // remove the one-time code from browser history
    let saved;
    try { saved = raw ? JSON.parse(raw) : null; }
    catch { throw new Error('Login expired. Start sign-in again from this page.'); }
    if (!saved || typeof saved.verifier !== 'string' || !Number.isFinite(saved.createdAt) || params.get('state') !== saved.state || Date.now() - saved.createdAt > 10 * 60 * 1000)
        throw new Error('Login expired or could not be verified. Start sign-in again from this page.');
    if (params.has('error') || !params.get('code'))
        throw new Error('Sign-in was not completed.');
    const result = await request('/api/auth/token', 'POST', { code: params.get('code'), codeVerifier: saved.verifier });
    saveSession(result);
    return result.user;
}
export function refreshSession() {
    refreshPromise ||= renewSession().finally(() => { refreshPromise = null; });
    return refreshPromise;
}
async function renewSession() {
    if (!refreshToken) throw new Error('Sign in again');
    const version = sessionVersion;
    try {
        const result = await request('/api/auth/refresh', 'POST', { refreshToken });
        if (version !== sessionVersion) throw new Error('Sign in again');
        saveSession(result);
        return result.user;
    } catch (e) {
        if (version === sessionVersion) clearSession();
        throw e;
    }
}
export async function logout() {
    // Finish any token rotation before revoking the session.
    if (refreshPromise) await refreshPromise;
    if (Date.now() >= expiresAt) await refreshSession();
    const result = await request('/api/auth/logout', 'POST', {});
    clearSession();
    location.assign(result.logoutUrl);
}
export const me = () => readUserResource('/api/users/me');
export const updateMe = input => request('/api/users/me', 'PUT', input);
export const listAudit = (query = '') => request(`/api/users/audit-logs${query ? `?${query}` : ''}`);
export const listUsers = (query = '') => readUserResource(`/api/users${query ? `?${query}` : ''}`);
/** Every Agent, across all pages (the API returns at most 100 per page). `status` is optional. */
export async function listAllAgents(status = '') {
    const agents = [];
    for (let page = 1; ; page += 1) {
        const query = new URLSearchParams({ role: 'Agent', ...(status && { status }), page: String(page), pageSize: '100' });
        const { items = [], totalItems = 0 } = await listUsers(query.toString());
        agents.push(...items);
        if (items.length === 0 || agents.length >= totalItems) return agents;
    }
}
export const createUser = (input, key) => request('/api/users', 'POST', input, { 'Idempotency-Key': key }); // reuse key for retries of the same form submission
export const operation = (jobId) => request(`/api/users/operations/${encodeURIComponent(jobId)}`);
export const updateUser = (id, input) => request(`/api/users/${encodeURIComponent(id)}`, 'PUT', input);
export const disableUser = (id, reason) => request(`/api/users/${encodeURIComponent(id)}/disable`, 'PUT', { reason });
export const requestPasswordReset = (email) => request('/api/auth/reset-password', 'POST', { email });
export const completePasswordReset = (email, code, newPassword) => request('/api/auth/reset-password', 'PUT', { email, code, newPassword });
export async function changePassword(currentPassword, newPassword) {
    if (refreshPromise) await refreshPromise;
    if (Date.now() >= expiresAt) await refreshSession();
    const result = await request('/api/users/me/password', 'PUT', { currentPassword, newPassword });
    clearSession();
    return result;
}
/**
 * Keep the existing UI's role/status literals when imported from its TypeScript store.
 * @returns {{id: string, username: string, name: string, email: string,
 * role: 'root_admin' | 'admin' | 'agent', status: 'active' | 'disabled' | 'pending_setup',
 * mfaEnabled: boolean, createdAt: string}}
 */
export function toExistingUi(user) {
    return { id: user.userId, username: user.email, name: `${user.firstName} ${user.lastName}`, email: user.email,
        role: user.isRootAdmin ? 'root_admin' : user.role === 'Admin' ? 'admin' : 'agent',
        status: user.status === 'Active' ? 'active' : user.status === 'PendingRegistration' ? 'pending_setup' : 'disabled',
        mfaEnabled: user.mfaEnabled, createdAt: user.createdAt };
}
