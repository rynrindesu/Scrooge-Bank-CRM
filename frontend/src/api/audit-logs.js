// Audit Trail across services. Each service serves its own audit_log through the shared
// listAuditLogs() handler, with the same query parameters and response everywhere,
// so the browser combines them; there is no central audit service.
import { authenticatedGet } from './users.js';
import { auditQuery, serviceHasMore } from './audit-view.js';

const env = import.meta.env ?? {};
const url = (...candidates) => (candidates.find(Boolean) || '').replace(/\/+$/, '');

// Deployed, every service shares the API domain; locally each runs on its own port.
export const AUDIT_SERVICES = [
    { id: 'users', label: 'Users', base: url(env.VITE_API_URL), path: '/api/users/audit-logs' },
    { id: 'clients', label: 'Clients', base: url(env.VITE_CLIENT_API_URL, 'http://localhost:3002'), path: '/api/admin/clients/audit-logs' },
    { id: 'transactions', label: 'Transactions', base: url(env.VITE_TRANSACTION_API_URL, 'http://localhost:3003'), path: '/api/admin/transactions/audit-logs' },
    { id: 'scoring', label: 'Scoring', base: url(env.VITE_SCORING_API_URL, env.VITE_API_URL), path: '/api/scoring/audit-logs' },
    { id: 'interactions', label: 'Interactions', base: url(env.VITE_INTERACTION_API_URL, env.VITE_API_URL, 'http://localhost:3005'), path: '/api/admin/interactions/audit-logs' },
    { id: 'documents', label: 'Documents', base: url(env.VITE_DOCUMENTS_API_URL, env.VITE_API_URL, 'http://localhost:3000'), path: '/api/onboarding/audit-logs' }
];

export const auditService = id => AUDIT_SERVICES.find(service => service.id === id);

// Resolve only IDs in the loaded rows, once per batch across all services.
// No global cache: a new session or Refresh must see current profile names.
export async function resolveAuditActors(items, { signal, get = authenticatedGet } = {}) {
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    const ids = [...new Set(items.filter(item => uuid.test(item.agentId)).map(item => item.agentId.toLowerCase()))];
    const actors = new Map();
    for (let offset = 0; offset < ids.length; offset += 100) {
        const query = new URLSearchParams({ ids: ids.slice(offset, offset + 100).join(',') });
        try {
            const data = await get(auditService('users').base, `/api/users/audit-actors?${query}`, { signal });
            for (const actor of data.items) actors.set(actor.userId.toLowerCase(), actor);
        } catch (error) {
            if (signal?.aborted) throw error;
            // Metadata failure must not hide successfully loaded audit records.
        }
    }
    return items.map(item => ({ ...item, actor: actors.get(item.agentId?.toLowerCase()) ?? null }));
}

/**
 * One page from one service, each row tagged with the service it came from.
 * `get` is authenticatedGet; tests pass a stand-in.
 */
async function fetchServiceAudit(serviceId, filters, page, { signal, get }) {
    const service = auditService(serviceId);
    const data = await get(service.base, `${service.path}?${auditQuery(filters, page)}`, { signal });
    return { ...data, items: data.items.map(item => ({ ...item, service: service.id })) };
}

export async function listServiceAudit(serviceId, filters, page = 1, { signal, get = authenticatedGet } = {}) {
    const data = await fetchServiceAudit(serviceId, filters, page, { signal, get });
    return { ...data, items: await resolveAuditActors(data.items, { signal, get }) };
}

/**
 * All services at once, in parallel. Without `previous` it loads page 1 everywhere;
 * with it ("Load more") it fetches the next page only from services that have more and
 * keeps what was already loaded. A failed service is marked `failed` and the others still
 * return. Returns { services: { [id]: { page, pageSize, totalItems, items, failed, error } } }.
 */
export async function listAllAudit(filters, { previous, signal, get = authenticatedGet } = {}) {
    const targets = previous
        ? AUDIT_SERVICES.filter(service => serviceHasMore(previous.services[service.id]))
        : AUDIT_SERVICES;
    const results = await Promise.allSettled(targets.map(service => {
        const page = previous ? previous.services[service.id].page + 1 : 1;
        return fetchServiceAudit(service.id, filters, page, { signal, get });
    }));
    const loaded = results.flatMap(result => result.status === 'fulfilled' ? result.value.items : []);
    const resolved = await resolveAuditActors(loaded, { signal, get });
    let offset = 0;
    const services = { ...previous?.services };
    targets.forEach((service, index) => {
        const result = results[index];
        const before = previous?.services[service.id];
        const items = result.status === 'fulfilled' ? resolved.slice(offset, offset + result.value.items.length) : [];
        offset += items.length;
        services[service.id] = result.status === 'fulfilled'
            ? { page: result.value.page, pageSize: result.value.pageSize, totalItems: result.value.totalItems,
                items: [...(before?.items ?? []), ...items], failed: false }
            // Rows already loaded stay; the service is marked unavailable until Refresh.
            : { page: before?.page ?? 0, pageSize: before?.pageSize ?? 20, totalItems: before?.totalItems ?? 0,
                items: before?.items ?? [], failed: true, error: result.reason };
    });
    return { services };
}

export const anyHasMore = state => Object.values(state.services).some(serviceHasMore);
