export const COMPLAINT_STATUSES = ['Open', 'Investigating', 'Resolved', 'Closed'];
export function normalizeLegacyInteraction(interaction) {
    let normalized = interaction;
    if (interaction.type === 'Call') normalized = { ...interaction, type: 'General Enquiry', channel: 'Phone' };
    else if (interaction.type === 'Email') normalized = { ...interaction, type: 'General Enquiry', channel: 'Email' };
    else if (interaction.type === 'Meeting') normalized = { ...interaction, type: 'General Enquiry' };
    if (normalized.channel === 'Chat' || normalized.channel === 'Video') normalized = { ...normalized, channel: 'Video Call' };
    return normalized;
}

export function needsFollowUpTask({ type, outcome }) {
    return outcome === 'Follow-up Required' || (type === 'Complaint' && outcome !== 'Resolved');
}

export function followUpTaskTitle({ type, id, notes = '' }) {
    const summary = notes.trim().replace(/\s+/g, ' ').slice(0, 100);
    return `${type}${id ? ` · ${id}` : ''}${summary ? `: ${summary}` : ''}`;
}

export function taskDisplayTitle({ notes = '', interactionType, interactionOutcome }) {
    const description = notes?.trim() || 'Follow-up task';
    if (interactionType === 'Complaint') return `Complaint: ${description}`;
    if (interactionOutcome === 'Follow-up Required') return `Follow-up required: ${description}`;
    return description;
}

export function isComplaintTask(task) {
    return Boolean(task?.interactionId && task?.interactionType === 'Complaint');
}

export function canCompleteTask(task) {
    return !isComplaintTask(task);
}

export function nextComplaintStatus(status) {
    if (status !== 'Open' && status !== 'Investigating' && status !== 'Resolved' && status !== 'Closed') return null;
    const index = COMPLAINT_STATUSES.indexOf(status);
    return COMPLAINT_STATUSES[index + 1] ?? null;
}

export function resumeInvestigationStatus(status) {
    return status === 'Resolved' ? 'Investigating' : null;
}

export function completeLinkedTasksOnComplaintClose(tasks, interactionId, nextStatus, completedAt) {
    if (nextStatus !== 'Closed') return { tasks, completedTaskIds: [] };
    const completedTaskIds = [];
    const updatedTasks = tasks.map((task) => {
        if (task.interactionId !== interactionId || task.status === 'Done') return task;
        completedTaskIds.push(task.id);
        return { ...task, status: 'Done', completedAt };
    });
    return { tasks: updatedTasks, completedTaskIds };
}

export function shouldResolveLinkedInteraction(task, linkedInteraction) {
    return Boolean(task?.interactionId && linkedInteraction);
}

const PRIORITY_ORDER = { High: 0, Med: 1, Low: 2 };

// Ongoing tasks sort by due date ('nearest' or 'furthest' first). Priority only breaks ties on the same due date,
// so changing the sort always reorders the list.
export function sortOngoingTasks(tasks, sort) {
    const direction = sort === 'furthest' ? -1 : 1;
    return [...tasks].sort((left, right) =>
        direction * (Date.parse(left.dueDate) - Date.parse(right.dueDate))
        || (PRIORITY_ORDER[left.priority] ?? 1) - (PRIORITY_ORDER[right.priority] ?? 1));
}
