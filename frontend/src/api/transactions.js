// Calls transaction-service for the Admin's Transactions screen:
//   listTransactions(filters)  every client's transactions, newest first, with filters and paging
// Replies go through transactions-view.js, which renames the fields to the ones the screen uses.
import { authenticatedGet } from './users.js';
import { transactionsQuery, mapTransactionPage } from './transactions-view.js';

// Same address as the Ingestion screen: transaction-service has its own while developing, and in AWS every
// service is behind the one API address.
const base = (import.meta.env?.VITE_TRANSACTION_API_URL || 'http://localhost:3003').replace(/\/+$/, '');

// `get` is replaceable so the tests can use a fake instead of the real signed-in request.
export function createTransactionsApi(get = authenticatedGet, baseUrl = base) {
    return {
        async listTransactions(filters = {}, { signal } = {}) {
            return mapTransactionPage(await get(baseUrl, `/api/admin/transactions?${transactionsQuery(filters)}`, { signal }));
        }
    };
}

export const { listTransactions } = createTransactionsApi();
