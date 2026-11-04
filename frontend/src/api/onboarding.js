import { authenticatedGet, authenticatedPost, authenticatedPut } from './users.js';

// Documents Service (Feature 6). In AWS every service sits behind the same API
// domain, so VITE_API_URL is enough; locally the service runs on its own port.
const base = (
    import.meta.env?.VITE_DOCUMENTS_API_URL
    || import.meta.env?.VITE_API_URL
    || 'http://localhost:3000'
).replace(/\/+$/, '');

// What crm-extraction can read (it checks the file's bytes, not its name).
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
// Still waiting on the upload or on extraction.
const IN_PROGRESS = ['Open', 'ExtractionPending'];

/** Throws a message the agent can act on, or returns nothing for a usable file. */
export function checkDocumentFile(file) {
    if (!file) throw new Error('Select an identity document.');
    if (!ACCEPTED_TYPES.includes(file.type)) throw new Error('Upload a JPEG, PNG or single-page PDF.');
    if (file.size === 0) throw new Error('The selected file is empty.');
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('The file must be 5 MB or smaller.');
}

/**
 * Starts a job and returns it with its short-lived upload URL. manualFields may be
 * partial; the agent completes them when reviewing the draft.
 */
/** IDT-125: documents.audit_log for the Admin Audit page (query built by auditQuery). */
export function listOnboardingAudit(query = '', { signal } = {}) {
    return authenticatedGet(base, `/api/onboarding/audit-logs${query ? `?${query}` : ''}`, { signal });
}

/**
 * includeBack (NRIC only) also returns backUploadUrl for the back of the card,
 * which crm-extraction reads the address from.
 */
export async function startOnboardingJob({ docType, manualFields = {}, includeBack = false }, { signal } = {}) {
    // The Documents API does not deduplicate job creation, so the key is only
    // there because the shared POST helper always sends one.
    const body = includeBack ? { docType, manualFields, includeBack } : { docType, manualFields };
    const job = await authenticatedPost(base, '/api/onboarding/jobs', body, crypto.randomUUID(), { signal });
    if (typeof job?.jobId !== 'string' || typeof job?.uploadUrl !== 'string'
        || (includeBack && typeof job?.backUploadUrl !== 'string')) {
        throw new Error('The onboarding job could not be started. Try again.');
    }
    return job;
}

/**
 * PUTs the file straight to S3. No Authorization header: the presigned URL is the
 * credential, and S3 would reject a request carrying both.
 */
export async function uploadDocument(uploadUrl, file, { signal } = {}) {
    checkDocumentFile(file);
    const response = await fetch(uploadUrl, {
        method: 'PUT', body: file, headers: { 'Content-Type': file.type }, signal,
    });
    if (!response.ok) {
        // Most often the 5-minute URL expired before the upload started.
        throw new Error('The document could not be uploaded. Start a new onboarding job and try again.');
    }
}

export function getOnboardingJob(jobId, { signal } = {}) {
    return authenticatedGet(base, `/api/onboarding/jobs/${encodeURIComponent(jobId)}`, { signal });
}

/**
 * A short-lived link to view the job's uploaded document (shown beside the review form).
 * @param {string} jobId
 * @param {{ signal?: AbortSignal, side?: 'front' | 'back' }} [options] side 'back' is the NRIC's back
 */
export function getDocumentLink(jobId, { signal, side = 'front' } = {}) {
    const query = side === 'back' ? '?side=back' : '';
    return authenticatedGet(base, `/api/onboarding/jobs/${encodeURIComponent(jobId)}/document${query}`, { signal });
}

/**
 * The agent's "Pending verification" list: summaries of jobs ready to review.
 * `statuses` defaults to the two reviewable ones; the dashboard also counts the
 * jobs still being extracted.
 * @param {{ page?: number, pageSize?: number, statuses?: string[], signal?: AbortSignal }} [options]
 */
export function listPendingJobs({ page = 1, pageSize = 20, statuses = ['ManualReview', 'ExtractionReady'], signal } = {}) {
    const query = new URLSearchParams({
        status: statuses.join(','), page: String(page), pageSize: String(pageSize),
    });
    return authenticatedGet(base, `/api/onboarding/jobs?${query}`, { signal });
}

/**
 * Review submit (IDT-96/97): the reviewed, corrected draft. On success the job
 * comes back Confirmed with the new clientId. The Documents API derives the
 * client-creation key from the job, so a retry can't create a second client;
 * the random key here only satisfies the shared POST helper.
 */
export function confirmOnboardingJob(jobId, fields, { signal } = {}) {
    return authenticatedPost(base, `/api/onboarding/jobs/${encodeURIComponent(jobId)}/confirm`, { fields },
        crypto.randomUUID(), { signal });
}

/** Discards a job that won't go ahead (reason required). No client is created. */
export function discardOnboardingJob(jobId, reason, { signal } = {}) {
    return authenticatedPut(base, `/api/onboarding/jobs/${encodeURIComponent(jobId)}/discard`, { reason }, { signal });
}

/** Runs extraction again for a job that looks stuck. Comes back 202 queued; keep polling the job. */
export function retryOnboardingExtraction(jobId, { signal } = {}) {
    return authenticatedPost(base, `/api/onboarding/jobs/${encodeURIComponent(jobId)}/retry-extraction`, {},
        crypto.randomUUID(), { signal });
}

/**
 * Polls the job until extraction has finished or `timeoutMs` passes (UX Path A).
 * Returns the last job seen; if it is still in progress, extraction carries on
 * in the background and the job appears in the pending list later (Path B).
 * @param {string} jobId
 * @param {{ signal?: AbortSignal, intervalMs?: number, timeoutMs?: number,
 *   onStatus?: (status: string) => void,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }} [options]
 */
export async function waitForExtraction(jobId, {
    signal, intervalMs = 3000, timeoutMs = 120000, onStatus, sleep = defaultSleep,
} = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const job = await getOnboardingJob(jobId, { signal });
        onStatus?.(job.status);
        if (!IN_PROGRESS.includes(job.status) || Date.now() + intervalMs > deadline) return job;
        await sleep(intervalMs, signal);
    }
}

function defaultSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason);
        }, { once: true });
    });
}
