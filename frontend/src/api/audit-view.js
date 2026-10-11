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
