// Calls transaction-service for the Ingestion screen (Admin only):
//   listIngestionBatches(filters)  the history of ingestion runs, newest first, with status, date and paging filters
//   getIngestionBatch(batchId)     one run in full, including its checksum and the rejected rows with their reasons
//   listRunBatches(since)          the Admin batches saved since a run was requested, for following that run. It is not the
//                                  history: it only covers the last 15 minutes and is not audited, unlike the two reads above
//   triggerIngestion()             asks for an ingestion run now (POST /api/transactions/ingest). It only queues the run
//                                  (202), so the result shows up later in the history
// Replies go through ingestion-view.js, which renames the fields to the ones the screen uses.
import { authenticatedGet, authenticatedPost } from './users.js';
import { ingestionQuery, mapBatchPage, mapBatchDetail } from './ingestion-view.js';

// transaction-service has its own address while developing (user-service 3001, client-service 3002,
// transaction-service 3003). In AWS every service is behind the one API address.
const base = (import.meta.env?.VITE_TRANSACTION_API_URL || 'http://localhost:3003').replace(/\/+$/, '');

// `get` and `post` are replaceable so the tests can use fakes instead of the real signed-in requests.
export function createIngestionApi(get = authenticatedGet, baseUrl = base, post = authenticatedPost) {
    return {
        async listIngestionBatches(filters = {}, { signal } = {}) {
            return mapBatchPage(await get(baseUrl, `/api/admin/ingestion-batches?${ingestionQuery(filters)}`, { signal }));
        },
        async getIngestionBatch(batchId, { signal } = {}) {
            return mapBatchDetail(await get(baseUrl, `/api/admin/ingestion-batches/${encodeURIComponent(batchId)}`, { signal }));
        },
        async listRunBatches(since, { signal } = {}) {
            return mapBatchPage(await get(baseUrl, `/api/transactions/ingest/status?since=${encodeURIComponent(new Date(since).toISOString())}`, { signal }));
        },
        async triggerIngestion({ signal } = {}) {
            // The request has no body. The shared POST helper always sends an Idempotency-Key, which this endpoint ignores.
            const result = await post(baseUrl, '/api/transactions/ingest', undefined, crypto.randomUUID(), { signal });
            if (result?.status !== 'queued') throw new Error('The ingestion request was not confirmed.');
            return { status: 'queued', requestId: result.requestId ?? null };
        }
    };
}

export const { listIngestionBatches, getIngestionBatch, listRunBatches, triggerIngestion } = createIngestionApi();
