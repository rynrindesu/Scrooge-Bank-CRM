// Short-lived, in-memory cache for one client's transaction reads (the list, the totals and one transaction's details), so
// closing and reopening the Transactions window, or going back to a filter, does not call transaction-service again.
// Memory only, like the sign-in tokens in users.js: transaction data is personal data and the server sends
// Cache-Control: no-store, so it is never written to localStorage, sessionStorage or disk. It is emptied when the session
// ends (users.js clearSession) and by the Refresh button.
// No React in here, so it can be tested with a fake clock.

export const TTL_MS = 12 * 60 * 1000; // an entry is used for at most this long
export const MAX_ENTRIES = 20; // lists and totals: the least recently used entry is dropped past this many
export const MAX_DETAIL_ENTRIES = 50; // transaction details have their own limit, and the least recently used one goes first

// The key is the request path: it already holds the client, the account, type, status, dates, page and page size in a fixed order.
const isDetail = (key) => key.startsWith('/api/transactions/');

export function createTransactionsCache({ now = () => Date.now(), ttlMs = TTL_MS, maxEntries = MAX_ENTRIES, maxDetailEntries = MAX_DETAIL_ENTRIES } = {}) {
    // A Map keeps insertion order, and a read moves its entry to the end, so the first key is the least recently used.
    const entries = new Map();

    const trim = (detail, limit) => {
        const keys = [...entries.keys()].filter(key => isDetail(key) === detail);
        for (const key of keys.slice(0, Math.max(0, keys.length - limit))) entries.delete(key);
    };

    return {
        get(key) {
            const entry = entries.get(key);
            if (!entry) return undefined;
            if (entry.expiresAt <= now()) {
                entries.delete(key);
                return undefined;
            }
            // An entry that is read again moves to the back, so the one used least recently is the first to go. Its expiry is unchanged.
            entries.delete(key);
            entries.set(key, entry);
            return entry.value;
        },
        set(key, value) {
            entries.delete(key); // a refreshed entry counts as the newest
            entries.set(key, { value, expiresAt: now() + ttlMs });
            trim(isDetail(key), isDetail(key) ? maxDetailEntries : maxEntries);
        },
        clear() {
            entries.clear();
        },
        // One client's entries only: the Refresh button reloads that client, not everyone's.
        clearClient(clientId) {
            const prefix = `/api/clients/${encodeURIComponent(clientId)}/`;
            for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
            // A transaction's details are keyed by its ID, which carries no client, so they go too.
            for (const key of [...entries.keys()]) if (isDetail(key)) entries.delete(key);
        },
        get size() {
            return entries.size;
        }
    };
}

// The one cache the app uses.
export const transactionsCache = createTransactionsCache();
