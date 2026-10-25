export function parsedValue(value) {
    if (value == null) return null;
    try { return JSON.parse(value); } catch { return value; }
}
export function displayValue(value) {
    if (value == null) return '—';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
}
export function auditSummary(entry) {
    const value = parsedValue(entry.afterValue);
    if (entry.attributeName) return `Updated ${entry.attributeName.replace(/([A-Z])/g, ' $1').toLowerCase()}`;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (value.event === 'COGNITO_AUTH_EVENT') return value.operation || 'Authentication event';
        if (value.event) return String(value.event).toLowerCase().replaceAll('_', ' ');
        if (value.resource === 'audit_log' && entry.crudAction === 'Read') return 'Audit records viewed';
        if (entry.crudAction === 'Create' && value.userId && value.role) return `${value.role} account created`;
    }
    return { Read: 'Records viewed', Create: 'Event recorded', Update: 'Record updated', Delete: 'Record deleted' }[entry.crudAction] || entry.crudAction;
}
export function auditOutcome(entry) {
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

// IDT-125: every service keeps its own audit_log behind the same audit-logs contract,
// so the Audit page reads one service's trail at a time.
export const AUDIT_SOURCES = {
    users: { label: 'User accounts and sign-in', description: 'User-account and authentication records.' },
    clients: { label: 'Client profiles and accounts', description: 'Client profile and account records.' },
    documents: { label: 'Document onboarding', description: 'Onboarding job and document extraction records.' },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function auditActorLabel(entry, source = 'users') {
    if (entry.agentId.startsWith('system:')) return 'System';
    if (source === 'users') return entry.agentId.startsWith('unknown:') ? 'Unknown actor' : 'Recorded actor';
    // Outside user-service the actor is a user ID or a service client ID.
    return UUID.test(entry.agentId) ? 'CRM user' : 'Internal service';
}
const LIST_TARGETS = {
    users: { 'users:list': 'User directory' },
    clients: { 'clients:list': 'Client list' },
    documents: { 'onboarding_jobs:list': 'Onboarding job list' },
};
const RECORD_TARGETS = { users: 'User record', clients: 'Client or account record', documents: 'Onboarding job' };
export function auditTargetLabel(entry, source = 'users') {
    if (entry.entityId === 'audit_log' || entry.entityId === 'audit:list') return 'Audit trail';
    const list = LIST_TARGETS[source]?.[entry.entityId];
    if (list) return list;
    if (source === 'users' && entry.entityId.startsWith('auth:')) return 'Authentication event';
    return RECORD_TARGETS[source] || 'Record';
}
