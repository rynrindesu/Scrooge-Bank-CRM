import { authenticatedGet, authenticatedPost, authenticatedPut } from './users.js';

const base = (
    import.meta.env?.VITE_INTERACTION_API_URL
    || import.meta.env?.VITE_API_URL
    || 'http://localhost:3005'
).replace(/\/+$/, '');

function clientPath(clientId, resource) {
    return `/api/clients/${encodeURIComponent(clientId)}/${resource}`;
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