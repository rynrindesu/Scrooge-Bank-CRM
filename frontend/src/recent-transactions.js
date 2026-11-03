// What the Transactions card on the client page shows. The top 5 transactions come from the snapshot, and the snapshot
// can fail in two ways: the request itself fails, or it answers 200 with `recentTransactions: null` because
// transaction-service was unreachable. Both are an error here. Only a successful load with no rows is "No transactions".
// No React in here, so it can be tested with a fake snapshot call.

export const RECENT_ERROR_MESSAGE = 'Recent transactions could not be loaded. Use View All Transactions to see the full history.';

export const RECENT_LOADING = Object.freeze({ phase: 'loading' });
const RECENT_ERROR = Object.freeze({ phase: 'error', message: RECENT_ERROR_MESSAGE });

// The card's state for a snapshot that came back.
export function toRecentTransactions(snapshot) {
    const items = snapshot?.recentTransactions?.items;
    if (!Array.isArray(items)) return RECENT_ERROR;
    return { phase: 'ready', items };
}

// Resolves to the card's next state, or to null when the request was cancelled (the card was closed or moved to another
// client), so a late answer never replaces what the card shows now.
export async function loadRecentTransactions(getSnapshot, clientId, { signal } = {}) {
    try {
        const snapshot = await getSnapshot(clientId, { signal });
        if (signal?.aborted) return null;
        return toRecentTransactions(snapshot);
    } catch {
        if (signal?.aborted) return null;
        return RECENT_ERROR;
    }
}

// Which parts of the card are on screen. View All Transactions is offered when there is something to open, and when the
// preview failed, because the full window loads its own data. It is not offered while loading or for a client with no
// transactions.
export function recentTransactionsView(state) {
    const phase = state?.phase;
    const hasRows = phase === 'ready' && state.items.length > 0;
    return {
        loading: phase === 'loading',
        rows: hasRows,
        empty: phase === 'ready' && !hasRows,
        error: phase === 'error',
        retry: phase === 'error',
        viewAll: hasRows || phase === 'error'
    };
}
