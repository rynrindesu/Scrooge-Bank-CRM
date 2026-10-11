// Prototype visibility only. The future client API must enforce this against
// its authenticated caller and persist an immutable created_by column.
export function canViewClient(user, client) {
    if (!user || !client) return false;
    if (user.role === 'admin' || user.role === 'root_admin') return true;
    return user.role === 'agent' && !!user.id && client.createdBy === user.id;
}

export function scopeClientState(state, user) {
    if (user?.role === 'admin' || user?.role === 'root_admin') return state;
    const clients = state.clients.filter(client => canViewClient(user, client));
    const ids = new Set(clients.map(client => client.id));
    const related = rows => rows.filter(row => ids.has(row.clientId));
    const accounts = related(state.accounts);
    const accountIds = new Set(accounts.map(account => account.id));
    const relatedMap = values => Object.fromEntries(Object.entries(values).filter(([id]) => ids.has(id)));
    return {
        ...state, clients, accounts,
        transactions: state.transactions.filter(row => accountIds.has(row.accountId)),
        interactions: related(state.interactions), tasks: related(state.tasks),
        risk: related(state.risk), goals: related(state.goals), docs: related(state.docs),
        insights: related(state.insights), riskRecalcs: relatedMap(state.riskRecalcs),
        insightsGenerating: relatedMap(state.insightsGenerating),
        onboardingJobs: state.onboardingJobs.filter(job => !!user?.id && job.createdBy === user.id && (!job.clientId || ids.has(job.clientId))),
        // These aggregate/admin-only records can reveal unrelated clients.
        riskJob: null, ingestionBatches: [], audit: [],
    };
}

export function canManageUser(actor, target) {
    if (!actor || !target || target.isRootAdmin) return false;
    return actor.role === 'root_admin' ? target.role === 'Admin' :
        actor.role === 'admin' && target.role === 'Agent' && target.createdBy === actor.id;
}
