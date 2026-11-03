// Turns the ingestion-batch API responses into the shape the Ingestion screen uses, and builds the list
// query. Pure functions only: no network, no storage, no tokens.
const STATUS_LABELS = { Successful: 'Successful', PartiallySuccessful: 'Partially Successful', Failed: 'Failed' };
// `EventDriven` is the scheduled run. `Admin` is for the future manual re-run.
const TRIGGER_LABELS = { EventDriven: 'Ingestion Scheduler', Admin: 'Admin' };
const MAX_PAGE_SIZE = 100;

const text = value => (value === undefined || value === null || value === '' ? null : String(value));

function positiveInt(value, fallback, max = Infinity) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback;
}

// Date inputs describe local calendar days, so the API receives UTC timestamps for the start and the end
// (inclusive) of the selected local days. A value that is not a date is left out.
function localDayBoundary(value, endOfDay) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00'}`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function ingestionQuery({ status, from, to, page = 1, pageSize = 20 } = {}) {
    const query = new URLSearchParams({
        page: String(positiveInt(page, 1)),
        pageSize: String(positiveInt(pageSize, 20, MAX_PAGE_SIZE))
    });
    if (Object.hasOwn(STATUS_LABELS, status)) query.set('status', status);
    const start = localDayBoundary(from, false);
    const end = localDayBoundary(to, true);
    if (start) query.set('from', start);
    if (end) query.set('to', end);
    return query.toString();
}

export function mapBatch(api) {
    return {
        batchId: api.batchId,
        sourceFile: text(api.sourceFile),
        startedAt: api.startTime,
        completedAt: api.endTime,
        status: STATUS_LABELS[api.status] ?? api.status,
        processed: api.recordsProcessed,
        accepted: api.recordsAccepted,
        rejected: api.recordsRejected,
        triggeredBy: TRIGGER_LABELS[api.triggeredBy] ?? api.triggeredBy,
        errorMessage: text(api.errorMessage)
    };
}

function mapRejection(entry) {
    const reasons = Array.isArray(entry?.reasons) ? entry.reasons.map(String) : [];
    return {
        row: entry?.row ?? null,
        transactionId: text(entry?.transactionId),
        accountId: text(entry?.accountId),
        reasons,
        reason: reasons.join('; ')
    };
}

export function mapBatchDetail(api) {
    return {
        ...mapBatch(api),
        checksum: text(api.checksum),
        rejectionDetails: Array.isArray(api.rejectionDetails) ? api.rejectionDetails.map(mapRejection) : []
    };
}

export function mapBatchPage(api) {
    return {
        items: Array.isArray(api?.items) ? api.items.map(mapBatch) : [],
        page: api?.page ?? 1,
        pageSize: api?.pageSize ?? 20,
        totalItems: api?.totalItems ?? 0
    };
}

// One page of a list that is already in memory (the rejection rows of a batch, which arrive all together).
// A page number that is too small or too large is moved to the nearest real page.
export function pageOf(items, page, size) {
    const list = Array.isArray(items) ? items : [];
    const pages = Math.max(1, Math.ceil(list.length / size));
    const current = Math.min(Math.max(1, Number.isInteger(page) ? page : 1), pages);
    const start = (current - 1) * size;
    return { rows: list.slice(start, start + size), page: current, pages, start, total: list.length };
}

// What the Admin is told when asking for an ingestion run fails. Only the status is used: nothing from the server's
// answer is shown.
export function triggerErrorMessage(error) {
    if (error?.status === 401) return 'Your session ended. Sign in again to start an ingestion run.';
    if (error?.status === 403) return 'You do not have permission to start an ingestion run.';
    return 'Ingestion could not be started. Try again later.';
}

// ---- Following a run the Admin has just asked for ----
// The browser's clock may be a little ahead of the server's, so a batch that started slightly before the request still counts.
export const CLOCK_TOLERANCE_MS = 30000;
// After this long without a batch, the waiting message explains why nothing may show up.
const SLOW_WAIT_MS = 15000;

// The batches saved by the Admin run that was just requested: Admin batches that started at or after the request.
export function batchesSince(batches, requestedAt) {
    return (Array.isArray(batches) ? batches : []).filter(batch => {
        const started = Date.parse(batch?.startedAt);
        return batch?.triggeredBy === 'Admin' && Number.isFinite(started) && started >= requestedAt - CLOCK_TOLERANCE_MS;
    });
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// What the Admin is told about the run: { text, tone }. A run that finds nothing new saves no batch, so "no batches" is
// only reported as a result once the waiting time is over (`timedOut`).
export function summariseRun(batches, { timedOut = false, waitedMs = 0 } = {}) {
    if (batches.length === 0) {
        if (!timedOut && waitedMs >= SLOW_WAIT_MS) {
            return { text: 'No new transactions have been saved yet. If all available files have already been ingested, the check will stop automatically after 90 seconds.', tone: 'neutral' };
        }
        return timedOut
            ? { text: 'No new batch was saved within a minute and a half. Usually this means every file on the server was already ingested. If you expected new data, check that the ingestion is running.', tone: 'neutral' }
            : { text: 'Ingestion queued. Waiting for the run to finish…', tone: 'neutral' };
    }
    const count = status => batches.filter(batch => batch.status === status).length;
    const failed = count('Failed');
    const partial = count('Partially Successful');
    const accepted = batches.reduce((sum, batch) => sum + (Number(batch.accepted) || 0), 0);
    const rejected = batches.reduce((sum, batch) => sum + (Number(batch.rejected) || 0), 0);
    const parts = [plural(batches.length, 'new batch', 'new batches'), `${plural(accepted, 'record')} accepted`, `${rejected} rejected`];
    if (failed) parts.push(`${failed} failed`);
    if (partial) parts.push(`${partial} partially successful`);
    return { text: `Run finished: ${parts.join(' · ')}.`, tone: failed ? 'danger' : partial || rejected ? 'amber' : 'signal' };
}
