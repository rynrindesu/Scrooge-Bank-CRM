import { authenticatedGet, authenticatedUpload, authenticatedPost, authenticatedPut } from './users.js';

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

/** IDT-125: clients.audit_log for the Admin Audit page (query built by auditQuery). */
export function listClientAudit(query = '', { signal } = {}) {
    return authenticatedGet(base, `/api/admin/clients/audit-logs${query ? `?${query}` : ''}`, { signal });
}

/**
 * Admin: every agent's clients. An empty status, agent or search means no filter.
 * search matches name, client ID or email across every page.
 * @param {{ page?: number, pageSize?: number, status?: string, assignedAgentId?: string, search?: string, signal?: AbortSignal }} options
 */
export function listAdminClients({ page = 1, pageSize = 20, status = '', assignedAgentId = '', search = '', signal } = {}) {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (status) query.set('status', status);
    if (assignedAgentId) query.set('assignedAgentId', assignedAgentId);
    if (search.trim()) query.set('search', search.trim());
    return authenticatedGet(base, `/api/admin/clients?${query}`, { signal });
}

export function getClient(clientId, { signal } = {}) {
    return authenticatedGet(
        base,
        `/api/clients/${encodeURIComponent(clientId)}`,
        { signal }
    );
}

// Sends only the changed fields; the API rejects read-only ones.
export function updateClient(clientId, changes, { signal } = {}) {
    return authenticatedPut(base, `/api/clients/${encodeURIComponent(clientId)}`, changes, { signal });
}

export function deactivateClient(clientId, reason, { signal } = {}) {
    return authenticatedPut(base, `/api/clients/${encodeURIComponent(clientId)}/deactivate`, { reason }, { signal });
}

// Admin only. Without assignedAgentId the client returns to its previous agent.
export function reactivateClient(clientId, reason, assignedAgentId, { signal } = {}) {
    const body = assignedAgentId ? { reason, assignedAgentId } : { reason };
    return authenticatedPut(base, `/api/clients/${encodeURIComponent(clientId)}/reactivate`, body, { signal });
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

export function listAccounts(clientId, { signal } = {}) {
    return authenticatedGet(base, `/api/clients/${encodeURIComponent(clientId)}/accounts`, { signal });
}

export async function createAccount(clientId, input, key, { signal } = {}) {
    const result = await authenticatedPost(base, `/api/clients/${encodeURIComponent(clientId)}/accounts`, input, key, { signal });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(result?.accountId) || result?.clientId !== clientId ||
        result?.type !== input.type || result?.currency !== input.currency ||
        result?.branchId !== input.branchId || result?.initialDeposit !== input.initialDeposit ||
        result?.status !== 'Active' ||
        typeof result?.openedAt !== 'string' || !Number.isFinite(Date.parse(result.openedAt))) {
        throw new Error('Account creation could not be confirmed. Retry the same submission.');
    }
    return result;
}

// The API checks the balance with transaction-service; 503 means it could not.
export function closeAccount(accountId, reason, { signal } = {}) {
    return authenticatedPut(base, `/api/accounts/${encodeURIComponent(accountId)}/close`, { reason }, { signal });
}
