export function actorLabel(entry) {
    const id = entry.agentId ?? '';
    if (id.startsWith('system:') || id.startsWith('service:') || id === 'SYSTEM') return 'System';
    if (id.startsWith('unknown:')) return 'Unknown actor';
    if (entry.actor?.name) return entry.actor.name;
    return 'Unknown actor';
}

export function parsedValue(value) {
    if (value == null) return null;
    try { return JSON.parse(value); } catch { return value; }
}
export function displayValue(value) {
    if (value == null) return '—';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
}
// Rows without a service tag are user-service rows (the page's original source).
const fromUsers = entry => !entry.service || entry.service === 'users';
export function auditSummary(entry) {
    const value = parsedValue(entry.afterValue);
    if (entry.attributeName) return `Updated ${entry.attributeName.replace(/([A-Z])/g, ' $1').toLowerCase()}`;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        // Every service's shared handler records its audit reads this way.
        if (value.resource === 'audit_log' && entry.crudAction === 'Read') return 'Audit records viewed';
        // Authentication events and account creation are user-service records.
        if (fromUsers(entry)) {
            if (value.event === 'COGNITO_AUTH_EVENT') return value.operation || 'Authentication event';
            if (value.event) return String(value.event).toLowerCase().replaceAll('_', ' ');
            if (entry.crudAction === 'Create' && value.userId && value.role) return `${value.role} account created`;
        }
    }
    return { Read: 'Records viewed', Create: 'Event recorded', Update: 'Record updated', Delete: 'Record deleted' }[entry.crudAction] || entry.crudAction;
}
export function auditOutcome(entry) {
    if (!fromUsers(entry)) return null;
    const value = parsedValue(entry.afterValue);
    if (value?.result === 'Observed') return 'Outcome unconfirmed';
    if (['Success', 'Failure', 'Accepted'].includes(value?.result)) return value.result;
    return null;
}
export function auditQuery(filters, page = 1) {
    const query = new URLSearchParams({ page: String(page), pageSize: '20' });
    for (const field of ['crudAction', 'agentId', 'entityId', 'attributeName']) {
        if (filters[field] !== undefined && filters[field] !== '') query.set(field, filters[field]);
    }
    if (filters.includeAuditReads) query.set('includeAuditReads', 'true');
    // Date inputs describe local calendar days. The API receives an explicit UTC
    // interval with an inclusive end at the final PostgreSQL microsecond of the
    // selected day. Advance by a calendar day to respect timezone/DST changes.
    if (filters.from) query.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
    if (filters.to) {
        const end = new Date(`${filters.to}T00:00:00`);
        end.setDate(end.getDate() + 1);
        query.set('to', new Date(end.getTime() - 1).toISOString().replace('.999Z', '.999999Z'));
    }
    return query.toString();
}

// Newest first, then logId descending: the order every service's endpoint uses.
// dateTime is always ISO UTC with milliseconds and Z, so strings compare in time order.
export function compareAuditRows(a, b) {
    if (a.dateTime !== b.dateTime) return a.dateTime > b.dateTime ? -1 : 1;
    if (a.logId !== b.logId) return a.logId > b.logId ? -1 : 1;
    return 0;
}

/** Whether a loaded service has another page to fetch. */
export function serviceHasMore(state) {
    return Boolean(state) && !state.failed && state.page * state.pageSize < state.totalItems;
}

/**
 * The rows loaded from every service, merged newest first. A service with more pages may
 * still hold rows newer than other services' older rows, so rows older than the oldest
 * row loaded from any such service are held back until "Load more" fetches the gap.
 */
export function mergeAuditRows(state) {
    const services = Object.values(state.services);
    const rows = services.flatMap(service => service.items).sort(compareAuditRows);
    const frontiers = services.filter(service => serviceHasMore(service) && service.items.length)
        .map(service => service.items[service.items.length - 1])
        .sort(compareAuditRows);
    if (!frontiers.length) return rows;
    const cutoff = frontiers[0];
    return rows.filter(row => compareAuditRows(row, cutoff) <= 0);
}
