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
