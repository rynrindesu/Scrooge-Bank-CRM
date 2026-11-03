// Which onboarding jobs an agent still has to deal with, and how each is described.
export const PROCESSING_STATUSES = ['Open', 'ExtractionPending'];
export const OUTSTANDING_STATUSES = ['ExtractionReady', 'ManualReview', ...PROCESSING_STATUSES];

// Extraction usually takes seconds, so a job this long without a status change gets flagged.
// Its Lambda may still be retrying, which is why the flag says "possibly" and the job stays open.
export const STUCK_AFTER_MS = 5 * 60 * 1000;

export function isJobProcessing(job) {
    return PROCESSING_STATUSES.includes(job?.status);
}

export function isJobStuck(job, now = Date.now()) {
    const changed = Date.parse(job?.updatedAt);
    return isJobProcessing(job) && Number.isFinite(changed) && now - changed >= STUCK_AFTER_MS;
}

/** Whether a list should read again soon: only a job still inside its normal time can change by itself. */
export function shouldRefreshJobs(jobs, now = Date.now()) {
    return jobs.some(job => isJobProcessing(job) && !isJobStuck(job, now));
}

function startedAt(job) {
    const started = new Date(job?.createdAt);
    if (Number.isNaN(started.getTime())) return '';
    return ` · started ${started.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

/** The line under a job's name in the Onboarding Jobs lists. */
export function jobNote(job, now = Date.now()) {
    if (isJobStuck(job, now)) return `Extraction hasn’t finished${startedAt(job)}`;
    if (isJobProcessing(job)) return `Reading the document${startedAt(job)}`;
    return job?.status === 'ManualReview' ? 'Low confidence, check carefully' : 'Fields ready for review';
}

/** What a stuck job's agent already typed, to start the manual form with. */
export function manualValuesFromJob(job) {
    const typed = Object.entries(job?.draft ?? {}).filter(([, value]) => value !== null && value !== undefined && value !== '');
    return { ...Object.fromEntries(typed), identityType: job?.docType };
}
