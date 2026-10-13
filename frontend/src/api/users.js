// Authentication, Admin Management and Agent Management use these real API calls.
// Access/refresh tokens remain in memory; reload requires sign-in again.
const base = (import.meta.env?.VITE_API_URL || '').replace(/\/$/, '');
let accessToken = null;
let refreshToken = null;
let expiresAt = 0;
let callbackPromise = null;
let refreshPromise = null;
let sessionVersion = 0;
export function clearSession() {
    sessionVersion += 1;
    accessToken = null;
    refreshToken = null;
    expiresAt = 0;
    callbackPromise = null;
}
function saveSession(result) {
    accessToken = result.accessToken;
    refreshToken = result.refreshToken || refreshToken;
    expiresAt = Date.now() + result.expiresIn * 1000;
}
export const sessionRefreshDelay = () => Math.max(1000, expiresAt - Date.now() - 60000);
async function request(path, method = 'GET', body, extraHeaders = {}) {
    const response = await fetch(`${base}${path}`, {
        method, signal: AbortSignal.timeout(20000), headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
            ...(accessToken && { Authorization: `Bearer ${accessToken}` }), ...extraHeaders },
        ...(body !== undefined && { body: JSON.stringify(body) })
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
    if (!response.ok) {
        const error = new Error(result.error?.message || 'Request failed');
        error.status = response.status;
        error.code = result.error?.code;
        error.details = result.error?.details;
        throw error;
    }
    return result;
}
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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
export const me = () => request('/api/users/me');
export const updateMe = input => request('/api/users/me', 'PUT', input);
export const listAudit = (query = '') => request(`/api/audit${query ? `?${query}` : ''}`);
export const listUsers = (query = '') => request(`/api/users${query ? `?${query}` : ''}`);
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
 * role: 'root_admin' | 'admin' | 'agent', status: 'active' | 'disabled',
 * mfaEnabled: boolean, createdAt: string}}
 */
export function toExistingUi(user) {
    return { id: user.userId, username: user.email, name: `${user.firstName} ${user.lastName}`, email: user.email,
        role: user.isRootAdmin ? 'root_admin' : user.role === 'Admin' ? 'admin' : 'agent',
        status: user.status === 'Active' ? 'active' : 'disabled',
        mfaEnabled: user.mfaEnabled, createdAt: user.createdAt };
}
