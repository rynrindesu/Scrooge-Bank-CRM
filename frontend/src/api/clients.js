import { authenticatedGet, authenticatedUpload } from './users.js';

const base = (
    import.meta.env?.VITE_CLIENT_API_URL
    || 'http://localhost:3002'
).replace(/\/+$/, '');

/**
 * @param {{
 *   page?: number,
 *   pageSize?: number,
 *   signal?: AbortSignal
 * }} options
 */
export function listClients({
    page = 1,
    pageSize = 20,
    signal
} = {}) {
    const query = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize)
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

export async function createClient(input, file, key, { signal } = {}) {
    if (!file) throw new Error('Select an identity document.');
    const form = new FormData();
    form.append('payload', JSON.stringify(input));
    form.append('document', file);
    const result = await authenticatedUpload(base, '/api/clients', form, key, { signal });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const validDocumentResult = uuid.test(result?.documentId) && result?.verificationStatus === 'Verified';
    if (!uuid.test(result?.clientId) || !validDocumentResult) {
        throw new Error('Client creation could not be confirmed. Retry the same submission.');
    }
    return result;
}
