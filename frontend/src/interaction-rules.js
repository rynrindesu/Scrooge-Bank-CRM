export const COMPLAINT_STATUSES = ['Open', 'Investigating', 'Resolved', 'Closed'];

export function needsFollowUpTask({ type, outcome }) {
    return outcome === 'Follow-up Required' || type === 'Complaint';
}

export function followUpTaskTitle({ type, id, notes = '' }) {
    const summary = notes.trim().replace(/\s+/g, ' ').slice(0, 100);
    return `${type}${id ? ` · ${id}` : ''}${summary ? ` — ${summary}` : ''}`;
}

export function nextComplaintStatus(status) {
    if (status !== 'Open' && status !== 'Investigating' && status !== 'Resolved' && status !== 'Closed') return null;
    const index = COMPLAINT_STATUSES.indexOf(status);
    return COMPLAINT_STATUSES[index + 1] ?? null;
}

export function shouldResolveLinkedInteraction(task, linkedInteraction) {
    return Boolean(task?.interactionId && linkedInteraction);
}
