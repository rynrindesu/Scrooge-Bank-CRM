// Which client/account actions a user sees, and how reason dialogs report failures.
// The API enforces the same rules; hiding an action is only a convenience.

export const REASON_MAX = 500;

/** Agents whose name contains `search` and whose status matches `status` ('' means any). */
export function matchingAgents(agents, search, status) {
    const needle = search.trim().toLowerCase();
    return agents.filter(agent => (!status || agent.status === status)
        && `${agent.firstName} ${agent.lastName}`.toLowerCase().includes(needle));
}

/** The All clients view (every agent, any status) is for Admins and Root Admin. */
export function canViewAllClients(user) {
    return user?.role === 'admin' || user?.role === 'root_admin';
}

/** Close account: Agents only, on Active accounts. */
export function canCloseAccount(user, account) {
    return user?.role === 'agent' && account?.status === 'Active';
}

/** Edit and Deactivate: Agents only, on Active clients. */
export function canManageClient(user, client) {
    return user?.role === 'agent' && client?.status === 'Active';
}

/** Reactivate: Admins and Root Admin only, on Deactivated clients. */
export function canReactivateClient(user, client) {
    return canViewAllClients(user) && client?.status === 'Deactivated';
}

/** A reason is ready once it has non-space text and fits the limit. */
export function reasonReady(reason) {
    const trimmed = (reason ?? '').trim();
    return trimmed.length > 0 && trimmed.length <= REASON_MAX;
}

/** The message shown inside a reason dialog when the request fails. */
export function reasonFailure(failure, {
    unavailable = 'This change could not be confirmed. Reload and check before trying again.',
    notFound = 'This client is no longer assigned to you.',
    forbidden = 'Only the assigned Agent can do this.'
} = {}) {
    if (failure?.status === 401) return 'Sign in again, then retry.';
    if (failure?.status === 403) return forbidden;
    if (failure?.status === 404) return notFound;
    if (failure?.status === 400) {
        // The reason's issue first, then any other field's (e.g. the chosen agent).
        const issue = failure.details?.find(detail => detail.field === 'reason')?.issue
            ?? failure.details?.[0]?.issue;
        return issue || failure.message;
    }
    if (failure?.status === 409) return failure.message;
    if (failure?.status === 503) return unavailable;
    return 'This change could not be confirmed. Reload and check before trying again.';
}
