import { authenticatedGet, authenticatedUpload } from './users.js';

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

export async function createClient(input, file, key, { signal } = {}) {
    const form = new FormData();
    form.append('payload', JSON.stringify(input));
    if (file) form.append('document', file);
    const result = await authenticatedUpload(base, '/api/clients', form, key, { signal });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let validDocumentResult = result?.documentId === null && result?.verificationStatus === 'Pending';
    if (file) validDocumentResult = uuid.test(result?.documentId) && result?.verificationStatus === 'Verified';
    if (!uuid.test(result?.clientId) || !validDocumentResult) {
        throw new Error('Client creation could not be confirmed. Retry the same submission.');
    }
    return result;
}
