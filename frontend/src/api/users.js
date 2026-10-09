<<<<<<< HEAD
// Authentication, Admin Management and Agent Management use these real API calls.
=======
// Authentication is wired into the store; other page APIs can be connected separately.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
// Access/refresh tokens remain in memory; reload requires sign-in again.
const base = (import.meta.env?.VITE_API_URL || 'http://localhost:3001').replace(/\/$/, '');
let accessToken = null;
let refreshToken = null;
let expiresAt = 0;
let callbackPromise = null;
let refreshPromise = null;
function saveSession(result) {
    accessToken = result.accessToken;
    refreshToken = result.refreshToken || refreshToken;
    expiresAt = Date.now() + result.expiresIn * 1000;
}
export const sessionRefreshDelay = () => Math.max(1000, expiresAt - Date.now() - 60000);
async function request(path, method = 'GET', body, extraHeaders = {}) {
    const response = await fetch(`${base}${path}`, {
<<<<<<< HEAD
        method, signal: AbortSignal.timeout(20000), headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
=======
        method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }),
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
            ...(accessToken && { Authorization: `Bearer ${accessToken}` }), ...extraHeaders },
        ...(body !== undefined && { body: JSON.stringify(body) })
    });
    const result = await response.json();
<<<<<<< HEAD
    if (!response.ok) {
        const error = new Error(result.error?.message || 'Request failed');
        error.status = response.status;
        error.code = result.error?.code;
        error.details = result.error?.details;
        throw error;
    }
=======
    if (!response.ok)
        throw new Error(result.error?.message || 'Request failed');
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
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
    try {
        const result = await request('/api/auth/refresh', 'POST', { refreshToken });
        saveSession(result);
        return result.user;
    } catch (e) {
        accessToken = null;
        refreshToken = null;
        throw e;
    }
}
export async function logout() {
    // Finish any token rotation before revoking the session.
    if (refreshPromise) await refreshPromise;
    if (Date.now() >= expiresAt) await refreshSession();
    const result = await request('/api/auth/logout', 'POST', {});
    accessToken = null;
    refreshToken = null;
    callbackPromise = null;
    location.assign(result.logoutUrl);
}
export const me = () => request('/api/users/me');
export const listUsers = (query = '') => request(`/api/users${query ? `?${query}` : ''}`);
export const createUser = (input, key) => request('/api/users', 'POST', input, { 'Idempotency-Key': key }); // reuse key for retries of the same form submission
export const operation = (jobId) => request(`/api/users/operations/${encodeURIComponent(jobId)}`);
export const updateUser = (id, input) => request(`/api/users/${encodeURIComponent(id)}`, 'PUT', input);
export const disableUser = (id, reason) => request(`/api/users/${encodeURIComponent(id)}/disable`, 'PUT', { reason });
export const requestPasswordReset = (email) => request('/api/auth/reset-password', 'POST', { email });
export const completePasswordReset = (email, code, newPassword) => request('/api/auth/reset-password', 'PUT', { email, code, newPassword });
export async function changePassword(currentPassword, newPassword) {
    const result = await request('/api/users/me/password', 'PUT', { currentPassword, newPassword });
    accessToken = null;
    refreshToken = null;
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
