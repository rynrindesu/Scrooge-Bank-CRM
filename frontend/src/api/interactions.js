import { authenticatedGet } from './users.js';
const base = (import.meta.env?.VITE_INTERACTION_SERVICE_URL || 'http://localhost:3005').replace(/\/+$/, '');

export function getSnapshot(clientId, { signal } = {}) {
    return authenticatedGet(base, `/api/clients/${encodeURIComponent(clientId)}/snapshot`, { signal });
}
