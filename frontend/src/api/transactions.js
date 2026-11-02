// Calls transaction-service for the Admin's Transactions screen:
//   listTransactions(filters)  every client's transactions, newest first, with filters and paging
// and, for the Agent's client page:
//   listClientTransactions(clientId, filters)         one client's transactions, with the account, type, status,
//                                                     date and paging filters
//   getClientTransactionSummary(clientId, filters)    that client's totals and per-day sums for the last days
//   getTransaction(transactionId)                     one transaction in full, for its detail window
// The three client reads are kept in memory for a few minutes (transactions-cache.js), so reopening the window or a filter does
// not call the service again. The Admin's list is not cached.
// Replies go through transactions-view.js, which renames the fields to the ones the screen uses.
import { authenticatedGet } from './users.js';
import { transactionsCache, createTransactionsCache } from './transactions-cache.js';
import { transactionsQuery, mapTransactionPage, mapTransactionDetail, summaryQuery, mapSummary } from './transactions-view.js';

// Same address as the Ingestion screen: transaction-service has its own while developing, and in AWS every
// service is behind the one API address.
const base = (import.meta.env?.VITE_TRANSACTION_API_URL || 'http://localhost:3003').replace(/\/+$/, '');

// `get` is replaceable so the tests can use a fake instead of the real signed-in request. Each api made without a `cache`
// gets its own empty one, so tests do not share entries.
export function createTransactionsApi(get = authenticatedGet, baseUrl = base, cache = createTransactionsCache()) {
    // The cache is looked at first, then the service. Only a successful answer is kept, and a request that was cancelled or
    // failed leaves nothing behind.
    const cached = async (path, map, signal) => {
        const hit = cache.get(path);
        if (hit !== undefined) return hit;
        const value = map(await get(baseUrl, path, { signal }));
        cache.set(path, value);
        return value;
    };
    return {
        async listTransactions(filters = {}, { signal } = {}) {
            return mapTransactionPage(await get(baseUrl, `/api/admin/transactions?${transactionsQuery(filters)}`, { signal }));
        },
        async listClientTransactions(clientId, filters = {}, { signal } = {}) {
            return cached(`/api/clients/${encodeURIComponent(clientId)}/transactions?${transactionsQuery({ ...filters, clientId: undefined })}`, mapTransactionPage, signal);
        },
        async getClientTransactionSummary(clientId, filters = {}, { signal } = {}) {
            return cached(`/api/clients/${encodeURIComponent(clientId)}/transactions/summary?${summaryQuery(filters)}`, mapSummary, signal);
        },
        async getTransaction(transactionId, { signal } = {}) {
            return cached(`/api/transactions/${encodeURIComponent(transactionId)}`, mapTransactionDetail, signal);
        },
        // The Refresh button: forget what is kept for this client so the next read goes to the service.
        refreshClient(clientId) {
            cache.clearClient(clientId);
        }
    };
}

export const { listTransactions, listClientTransactions, getClientTransactionSummary, getTransaction, refreshClient: refreshClientTransactions } = createTransactionsApi(authenticatedGet, base, transactionsCache);
