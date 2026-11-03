import { authenticatedGet, authenticatedPost, authenticatedPut } from './users.js';
const base = (import.meta.env?.VITE_INTERACTION_SERVICE_URL || 'http://localhost:3005').replace(/\/+$/, '');

function clientPath(clientId, resource) {
    return `/api/clients/${encodeURIComponent(clientId)}/${resource}`;
}

export function getSnapshot(clientId, { signal } = {}) {
    return authenticatedGet(base, `/api/clients/${encodeURIComponent(clientId)}/snapshot`, { signal });
}

// `retry` asks for a new summary after the last one failed; without it a failure is only reported.
/**
 * @param {string} clientId
 * @param {{ signal?: AbortSignal, retry?: boolean }} [options]
 */
export function getCaseSummary(clientId, { signal, retry = false } = {}) {
    return authenticatedGet(base, `/api/clients/${encodeURIComponent(clientId)}/case-summary${retry ? '?retry=true' : ''}`, { signal });
}

export function listClientGoals(clientId, { signal } = {}) {
    return authenticatedGet(base, clientPath(clientId, 'goals'), { signal });
}

export function createClientGoal(clientId, input, { signal, key = crypto.randomUUID() } = {}) {
    return authenticatedPost(base, clientPath(clientId, 'goals'), input, key, { signal });
}

export function updateClientGoal(goalId, input, { signal } = {}) {
    return authenticatedPut(base, `/api/goals/${encodeURIComponent(goalId)}`, input, { signal });
}

export function listClientInteractions(clientId, { signal } = {}) {
    return authenticatedGet(base, clientPath(clientId, 'interactions'), { signal });
}

export function createClientInteraction(clientId, input, { signal, key = crypto.randomUUID() } = {}) {
    return authenticatedPost(base, clientPath(clientId, 'interactions'), input, key, { signal });
}

export function listClientTasks(clientId, { signal } = {}) {
    return authenticatedGet(base, clientPath(clientId, 'tasks'), { signal });
}

export function createClientTask(clientId, input, { signal, key = crypto.randomUUID() } = {}) {
    return authenticatedPost(base, clientPath(clientId, 'tasks'), input, key, { signal });
}

export function updateClientTaskStatus(taskId, input, { signal } = {}) {
    return authenticatedPut(base, `/api/tasks/${encodeURIComponent(taskId)}/status`, input, { signal });
}

export function updateClientComplaintStatus(clientId, interactionId, complaintStatus, { signal } = {}) {
    return authenticatedPut(base, clientPath(clientId, `interactions/${encodeURIComponent(interactionId)}/complaint-status`), { complaintStatus }, { signal });
}

export function listAgentTasks(agentId, { signal, page = 1, pageSize = 100 } = {}) {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return authenticatedGet(base, `/api/agents/${encodeURIComponent(agentId)}/tasks?${query}`, { signal });
}

export function listAdminInteractions(filters = {}, { signal } = {}) {
    const params = new URLSearchParams();
    if (filters.agentId) params.set('agentId', filters.agentId);
    if (filters.type) params.set('type', filters.type);
    if (filters.status) params.set('status', filters.status);
    if (filters.complaintStatus) params.set('complaintStatus', filters.complaintStatus);
    if (filters.page) params.set('page', String(filters.page));
    if (filters.pageSize) params.set('pageSize', String(filters.pageSize));
    const qs = params.toString();
    return authenticatedGet(base, `/api/admin/interactions${qs ? `?${qs}` : ''}`, { signal });
}
