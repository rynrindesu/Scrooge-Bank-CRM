import { authenticatedGet } from './users.js';

const base = (
    import.meta.env?.VITE_CLIENT_API_URL
    || 'http://localhost:3002'
).replace(/\/+$/, '');

/**
 * @param {{
 *   limit?: number,
 *   offset?: number,
 *   signal?: AbortSignal
 * }} options
 */
export function listClients({
    limit = 20,
    offset = 0,
    signal
} = {}) {
    const query = new URLSearchParams({
        limit: String(limit),
        offset: String(offset)
    });

    return authenticatedGet(
        base,
        `/api/clients?${query}`,
        { signal }
    );
}

export function getClient(clientId, { signal } = {}) {
    return authenticatedGet(
        base,
        `/api/clients/${encodeURIComponent(clientId)}`,
        { signal }
    );
}
