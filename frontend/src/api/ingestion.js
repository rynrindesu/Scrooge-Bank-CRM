// Calls transaction-service for the Ingestion screen (Admin only):
//   listIngestionBatches(filters)  the history of ingestion runs, newest first, with status, date and paging filters
//   getIngestionBatch(batchId)     one run in full, including its checksum and the rejected rows with their reasons
// Replies go through ingestion-view.js, which renames the fields to the ones the screen uses.
import { authenticatedGet } from './users.js';
import { ingestionQuery, mapBatchPage, mapBatchDetail } from './ingestion-view.js';

// transaction-service has its own address while developing (user-service 3001, client-service 3002,
// transaction-service 3003). In AWS every service is behind the one API address.
const base = (import.meta.env?.VITE_TRANSACTION_API_URL || 'http://localhost:3003').replace(/\/+$/, '');

// `get` is replaceable so the tests can use a fake instead of the real signed-in request.
export function createIngestionApi(get = authenticatedGet, baseUrl = base) {
    return {
        async listIngestionBatches(filters = {}, { signal } = {}) {
            return mapBatchPage(await get(baseUrl, `/api/admin/ingestion-batches?${ingestionQuery(filters)}`, { signal }));
        },
        async getIngestionBatch(batchId, { signal } = {}) {
            return mapBatchDetail(await get(baseUrl, `/api/admin/ingestion-batches/${encodeURIComponent(batchId)}`, { signal }));
        }
    };
}

export const { listIngestionBatches, getIngestionBatch } = createIngestionApi();
