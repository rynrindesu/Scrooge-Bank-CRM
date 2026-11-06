export function actorLabel(entry) {
    const id = entry.agentId ?? '';
    if (id === 'unknown:cognito') return 'Cognito (user not identified)';
    if (id.startsWith('system:') || id.startsWith('service:') || id === 'SYSTEM') return 'System';
    if (id.startsWith('unknown:')) return 'Unknown actor';
    if (entry.actor?.name) return entry.actor.name;
    return 'Unknown actor';
}

export function parsedValue(value) {
    if (value == null) return null;
    try { return JSON.parse(value); } catch { return value; }
}
export function displayValue(value) {
    if (value == null) return '—';
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
}
// Rows without a service tag are user-service rows (the page's original source).
const fromUsers = entry => !entry.service || entry.service === 'users';
// Transaction-service rows written by the ingestion Lambda (one per file) and by "Run ingestion now". Only these.
const BATCH_STATUSES = { Successful: 'Successful', PartiallySuccessful: 'Partially successful', Failed: 'Failed' };
function ingestionRow(entry) {
    if (entry.service !== 'transactions' || entry.crudAction !== 'Create') return null;
    const value = parsedValue(entry.afterValue);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.action === 'IngestionRequested') return { request: true };
    if (!(value.status in BATCH_STATUSES) || !Number.isInteger(value.recordsProcessed)) return null;
    return { batch: value };
}
// The stored details of an ingestion row, shaped for the detail window (null for every other row).
export function ingestionDetails(entry) {
    const row = ingestionRow(entry);
    if (row?.request) return { kind: 'request', triggeredBy: parsedValue(entry.afterValue).triggeredBy ?? null };
    if (!row?.batch) return null;
    const b = row.batch;
    const started = Date.parse(b.startTime);
    const ended = Date.parse(b.endTime);
    return {
        kind: 'batch',
        file: b.sourceFile ?? null,
        status: BATCH_STATUSES[b.status],
        startTime: b.startTime ?? null,
        endTime: b.endTime ?? null,
        seconds: Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? Math.round((ended - started) / 1000) : null,
        processed: b.recordsProcessed,
        accepted: b.recordsAccepted,
        rejected: b.recordsRejected,
        error: b.errorMessage ?? null,
        rejections: Array.isArray(b.rejections) ? b.rejections : [],
        truncated: b.rejectionsTruncated === true,
    };
}
// What a transaction-service Read row was about. New rows carry a resource tag; the list reads are known by their target.
// Maps, not objects, so an unexpected tag can never match something inherited.
const TRANSACTION_READS = new Map([
    ['client-transactions', { summary: "Viewed a client's transactions", target: 'Client' }],
    ['client-transactions-summary', { summary: "Viewed a client's transaction summary", target: 'Client' }],
    ['account-transactions', { summary: "Viewed an account's transactions", target: 'Account' }],
    ['transaction', { summary: 'Viewed a transaction', target: 'Transaction' }],
    ['ingestion-batch', { summary: 'Viewed an ingestion batch', target: 'Ingestion batch' }],
]);
const TRANSACTION_LIST_READS = new Map([
    ['transactions:list', { summary: 'Viewed all transactions', target: 'Transaction list' }],
    ['ingestion-batches:list', { summary: 'Viewed ingestion history', target: 'Ingestion history' }],
    ['transactions:signals', { summary: 'Scoring read transaction signals', target: 'Transaction signals' }],
]);
function transactionRead(entry) {
    if (entry.service !== 'transactions' || entry.crudAction !== 'Read') return null;
    const resource = parsedValue(entry.afterValue)?.resource;
    if (typeof resource === 'string' && TRANSACTION_READS.has(resource)) return TRANSACTION_READS.get(resource);
    return TRANSACTION_LIST_READS.get(entry.entityId) ?? null;
}
export const transactionReadTarget = entry => transactionRead(entry)?.target ?? null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Exact service/resource matches: old or unknown reads must not be guessed.
const DIRECTORY_READS = new Map([
    ['users:id:users:list', ['Viewed user directory', 'User directory']],
    ['clients:id:clients:list', ['Viewed client directory', 'Client directory']],
    ['clients:id:clients:active-accounts', ['Viewed active client accounts', 'Active account list']],
    ['clients:entityType:AccountList', ["Viewed a client's accounts", 'Account list']],
    ['scoring:id:churn-scores:list', ['Viewed churn score list', 'Churn score list']],
    ['interactions:id:admin-interactions', ['Viewed interaction directory', 'Interaction directory']],
    ['interactions:resource:client_goal', ["Viewed a client's goals", 'Goal list']],
    ['interactions:resource:interaction', ["Viewed a client's interactions", 'Interaction list']],
    ['interactions:resource:task', ["Viewed a client's tasks", 'Task list']],
]);
export function readDescription(entry) {
    if (entry.crudAction !== 'Read') return null;
    const service = entry.service || 'users';
    const value = parsedValue(entry.afterValue);
    if (value?.resource === 'audit_log') return null;
    const keys = [`${service}:id:${entry.entityId}`, `${service}:resource:${value?.resource}`,
        `${service}:entityType:${value?.entityType}`];
    const directory = keys.map(key => DIRECTORY_READS.get(key)).find(Boolean);
    if (directory) {
        if (service === 'users' && ['Admin', 'Agent'].includes(value?.role)) {
            return { summary: `Viewed ${value.role} directory`, target: `${value.role} directory` };
        }
        return { summary: directory[0], target: directory[1] };
    }
    if (service === 'users' && UUID.test(entry.entityId)) {
        return { summary: 'Viewed user profile', target: 'User profile' };
    }
    if (service === 'clients' && value?.resource === 'client-profile') {
        return { summary: 'Viewed client profile', target: 'Client profile' };
    }
    return null;
}
// Documents-service rows (onboarding jobs), labelled the same way as the transaction reads above.
export const fieldName = field => field.replace(/_/g, ' ').replace(/([A-Z])/g, ' $1').toLowerCase().trim();
const JOB_STATUSES = new Map([
    ['ExtractionPending', 'Extraction started'], ['ManualReview', 'Sent to manual review'],
    ['ExtractionReady', 'Extraction ready for review'], ['Confirmed', 'Onboarding confirmed'], ['Discarded', 'Onboarding job discarded'],
]);
function documentRecord(entry) {
    if (entry.service !== 'documents') return null;
    const job = summary => ({ summary, target: 'Onboarding job' });
    const value = parsedValue(entry.afterValue);
    const object = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (entry.crudAction === 'Read') {
        if (entry.entityId === 'onboarding_jobs:list') return { summary: 'Viewed the onboarding queue', target: 'Onboarding queue' };
        if (object.document === 'viewed') return job(`Viewed the uploaded document${object.side === 'back' ? ' (back)' : ''}`);
        return UUID.test(entry.entityId) ? job('Viewed an onboarding job') : null;
    }
    if (entry.crudAction === 'Create') return object.docType ? job(`Onboarding started (${object.docType})`) : null;
    if (entry.crudAction !== 'Update' || !entry.attributeName) return null;
    switch (entry.attributeName) {
    case 'status': {
        const status = typeof value === 'string' ? value : object.status;
        return job(JOB_STATUSES.get(status) ?? `Status changed to ${status}`);
    }
    case 'extraction':
        return job(Number.isFinite(object.confidenceScore) ? `Document extracted (${object.confidenceScore}% confidence)` : 'Document extracted');
    case 'extraction_error': return job('Extraction problem recorded');
    case 'overall_confidence': return job('Confidence score recorded');
    case 'confirmation':
        return object.outcome === 'Rejected' ? job(`Confirmation rejected${object.reason ? `: ${object.reason}` : ''}`) : job('Client created from onboarding');
    default: return job(`Agent corrected ${fieldName(entry.attributeName)}`);
    }
}
export const onboardingTarget = entry => documentRecord(entry)?.target ?? null;
export const ingestionTarget = entry => {
    const row = ingestionRow(entry);
    return row?.batch ? 'Ingestion batch' : row?.request ? 'Ingestion request' : null;
};
function ingestionSummary({ request, batch }) {
    if (request) return 'Ingestion run requested';
    const status = BATCH_STATUSES[batch.status];
    if (batch.status === 'Failed' && batch.errorMessage) return `Ingestion ${status.toLowerCase()}: ${batch.errorMessage}`;
    const accepted = `${batch.recordsAccepted} of ${batch.recordsProcessed} accepted`;
    return batch.recordsRejected ? `Ingestion ${status.toLowerCase()}: ${accepted}, ${batch.recordsRejected} rejected` : `Ingestion ${status.toLowerCase()}: ${accepted}`;
}
export function auditSummary(entry) {
    const value = parsedValue(entry.afterValue);
    const description = readDescription(entry);
    if (description) return description.summary;
    const ingestion = ingestionRow(entry);
    if (ingestion) return ingestionSummary(ingestion);
    const read = transactionRead(entry);
    if (read) return read.summary;
    const onboarding = documentRecord(entry);
    if (onboarding) return onboarding.summary;
    if (entry.attributeName) return `Updated ${entry.attributeName.replace(/([A-Z])/g, ' $1').toLowerCase()}`;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        // Every service's shared handler records its audit reads this way.
        if (value.resource === 'audit_log' && entry.crudAction === 'Read') return 'Audit records viewed';
        // Authentication events and account creation are user-service records.
        if (fromUsers(entry)) {
            if (value.event === 'COGNITO_AUTH_EVENT') return value.operation || 'Authentication event';
            if (value.event) return String(value.event).toLowerCase().replaceAll('_', ' ');
            if (entry.crudAction === 'Create' && value.userId && value.role) return `${value.role} account created`;
        }
    }
    return { Read: 'Records viewed', Create: 'Event recorded', Update: 'Record updated', Delete: 'Record deleted' }[entry.crudAction] || entry.crudAction;
}
export function auditOutcome(entry) {
    if (!fromUsers(entry)) return null;
    const value = parsedValue(entry.afterValue);
    if (value?.result === 'Observed') return 'Outcome unconfirmed';
    if (['Success', 'Failure', 'Accepted'].includes(value?.result)) return value.result;
    return null;
}
export const AUDIT_PAGE_SIZE = 25;

export function auditQuery(filters, page = 1) {
    const query = new URLSearchParams({ page: String(page), pageSize: String(AUDIT_PAGE_SIZE) });
    for (const field of ['crudAction', 'agentId', 'entityId', 'attributeName']) {
        if (filters[field] !== undefined && filters[field] !== '') query.set(field, filters[field]);
    }
    if (filters.includeAuditReads) query.set('includeAuditReads', 'true');
    // Send false explicitly so older API consumers can keep their existing defaults.
    query.set('includeListReads', String(filters.includeListReads === true));
    // Date inputs describe local calendar days. The API receives an explicit UTC
    // interval with an inclusive end at the final PostgreSQL microsecond of the
    // selected day. Advance by a calendar day to respect timezone/DST changes.
    if (filters.from) query.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
    if (filters.to) {
        const end = new Date(`${filters.to}T00:00:00`);
        end.setDate(end.getDate() + 1);
        query.set('to', new Date(end.getTime() - 1).toISOString().replace('.999Z', '.999999Z'));
    }
    return query.toString();
}

// Newest first, then logId descending: the order every service's endpoint uses.
// dateTime is always ISO UTC with milliseconds and Z, so strings compare in time order.
export function compareAuditRows(a, b) {
    if (a.dateTime !== b.dateTime) return a.dateTime > b.dateTime ? -1 : 1;
    if (a.logId !== b.logId) return a.logId > b.logId ? -1 : 1;
    // IDs are unique within a service, but two services can contain the same ID.
    if (a.service !== b.service) return (a.service ?? '') > (b.service ?? '') ? -1 : 1;
    return 0;
}

/** Whether a loaded service has another page to fetch. */
export function serviceHasMore(state) {
    return Boolean(state) && !state.failed && state.page * state.pageSize < state.totalItems;
}

/**
 * The rows loaded from every service, merged newest first. A service with more pages may
 * still hold rows newer than other services' older rows, so rows older than the oldest
 * row loaded from any such service are held back until the requested page fetches the gap.
 */
export function mergeAuditRows(state) {
    const services = Object.values(state.services);
    const rows = services.flatMap(service => service.items).sort(compareAuditRows);
    const frontiers = services.filter(service => serviceHasMore(service) && service.items.length)
        .map(service => service.items[service.items.length - 1])
        .sort(compareAuditRows);
    if (!frontiers.length) return rows;
    const cutoff = frontiers[0];
    return rows.filter(row => compareAuditRows(row, cutoff) <= 0);
}

// "Changed field" suggestions for the Audit Trail filter (P15-03). The filter matches
// attributeName exactly, so these are the names each service writes on its Update rows.
// Keep in step with the auditChanges()/writeAudit() calls in each service.
const CLIENT_PROFILE_FIELDS = ['fullName', 'firstName', 'lastName', 'dateOfBirth', 'gender',
    'countryOfBirth', 'nationality', 'email', 'phoneNumber', 'address', 'city', 'state',
    'country', 'postalCode', 'employmentStatus', 'occupation', 'employerName',
    'sourceOfIncome', 'annualIncomeBracket'];
export const AUDIT_FIELDS = {
    users: ['firstName', 'lastName', 'status', 'disabledReason'],
    clients: [...CLIENT_PROFILE_FIELDS, 'status', 'assignedAgentId', 'deactivationReason',
        'reactivationReason', 'accountStatus', 'closureReason'],
    transactions: [],
    scoring: ['riskLevel', 'reasoning', 'followUpTask', 'status'],
    interactions: ['status', 'notes', 'outcome', 'complaint_status', 'current_amount'],
    documents: [...CLIENT_PROFILE_FIELDS, 'identityNumber', 'expiryDate', 'status',
        'confirmation', 'extraction', 'extraction_error', 'overall_confidence'],
};

/** Field names to suggest for one service, or for every service when none is chosen. */
export function auditFieldSuggestions(service) {
    const names = service ? AUDIT_FIELDS[service] || [] : Object.values(AUDIT_FIELDS).flat();
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}
