// Calls transaction-service for the Admin's Transactions screen:
//   listTransactions(filters)  every client's transactions, newest first, with filters and paging
// and, for the Agent's client page:
//   listClientTransactions(clientId, filters)         one client's transactions, with the account, type, status,
//                                                     date and paging filters
//   getClientTransactionSummary(clientId, filters)    that client's totals and per-day sums for the last days
//   getTransaction(transactionId)                     one transaction in full, for its detail window
// Replies go through transactions-view.js, which renames the fields to the ones the screen uses.
import { authenticatedGet } from './users.js';
import { transactionsQuery, mapTransactionPage, mapTransactionDetail, summaryQuery, mapSummary } from './transactions-view.js';

// Same address as the Ingestion screen: transaction-service has its own while developing, and in AWS every
// service is behind the one API address.
const base = (import.meta.env?.VITE_TRANSACTION_API_URL || 'http://localhost:3003').replace(/\/+$/, '');

// `get` is replaceable so the tests can use a fake instead of the real signed-in request.
export function createTransactionsApi(get = authenticatedGet, baseUrl = base) {
    return {
        async listTransactions(filters = {}, { signal } = {}) {
            return mapTransactionPage(await get(baseUrl, `/api/admin/transactions?${transactionsQuery(filters)}`, { signal }));
        },
        async listClientTransactions(clientId, filters = {}, { signal } = {}) {
            return mapTransactionPage(await get(baseUrl, `/api/clients/${encodeURIComponent(clientId)}/transactions?${transactionsQuery({ ...filters, clientId: undefined })}`, { signal }));
        },
        async getClientTransactionSummary(clientId, filters = {}, { signal } = {}) {
            return mapSummary(await get(baseUrl, `/api/clients/${encodeURIComponent(clientId)}/transactions/summary?${summaryQuery(filters)}`, { signal }));
        },
        async getTransaction(transactionId, { signal } = {}) {
            return mapTransactionDetail(await get(baseUrl, `/api/transactions/${encodeURIComponent(transactionId)}`, { signal }));
        }
    };
}

export const { listTransactions, listClientTransactions, getClientTransactionSummary, getTransaction } = createTransactionsApi();
