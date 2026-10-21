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
        if (entry.action === 'Create' && value.userId && value.role) return `${value.role} account created`;
    }
    return { Read: 'Records viewed', Create: 'Event recorded', Update: 'Record updated', Delete: 'Record deleted' }[entry.action] || entry.action;
}
export function auditOutcome(entry) {
    const value = parsedValue(entry.afterValue);
    if (value?.result === 'Observed') return 'Outcome unconfirmed';
    if (['Success', 'Failure', 'Accepted'].includes(value?.result)) return value.result;
    return null;
}
export function auditQuery(filters, cursor) {
    const query = new URLSearchParams({ pageSize: '25' });
    for (const field of ['action', 'actorId', 'targetId']) if (filters[field]?.trim()) query.set(field, filters[field].trim());
    // Date inputs describe local calendar days. The API receives an explicit UTC
    // interval with an exclusive end, including the entire final selected day.
    if (filters.from) query.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
    if (filters.to) {
        const end = new Date(`${filters.to}T00:00:00`);
        end.setDate(end.getDate() + 1);
        query.set('to', end.toISOString());
    }
    if (cursor) query.set('cursor', cursor);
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
    if (entry.actorName) return entry.actorName;
    if (entry.actorId.startsWith('system:')) return 'System';
    if (source === 'users') return entry.actorId.startsWith('unknown:') ? 'Unknown actor' : 'Unmapped actor';
    // Only user-service stores names; elsewhere the actor is a user ID or a service client ID.
    return UUID.test(entry.actorId) ? 'CRM user' : 'Internal service';
}
const LIST_TARGETS = {
    users: { 'users:list': 'User directory' },
    clients: { 'clients:list': 'Client list' },
    documents: { 'onboarding_jobs:list': 'Onboarding job list' },
};
const RECORD_TARGETS = { users: 'User record', clients: 'Client or account record', documents: 'Onboarding job' };
export function auditTargetLabel(entry, source = 'users') {
    if (entry.targetName) return entry.targetName;
    if (entry.targetId === 'audit:list') return 'Audit trail';
    const list = LIST_TARGETS[source]?.[entry.targetId];
    if (list) return list;
    if (source === 'users' && entry.targetId.startsWith('auth:')) return 'Authentication event';
    return RECORD_TARGETS[source] || 'Record';
}
