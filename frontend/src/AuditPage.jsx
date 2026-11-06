import React, { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { Panel, Button, Field, Input, Select, Badge, Modal, Empty, KeyVal } from './ui';
import { AUDIT_SERVICES, auditService, listServiceAudit, listAllAudit } from './api/audit-logs.js';
import { AUDIT_PAGE_SIZE, actorLabel, parsedValue, displayValue, auditSummary, auditOutcome, auditQuery, auditFieldSuggestions, fieldName, ingestionTarget, ingestionDetails, transactionReadTarget, onboardingTarget, readDescription } from './api/audit-view.js';

const blankFilters = { crudAction: '', agentId: '', entityId: '', attributeName: '', from: '', to: '', includeAuditReads: false, includeListReads: false };
const ALL = '';
const time = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const recordNames = { users: 'User record', clients: 'Client record', transactions: 'Transaction record', scoring: 'Scoring record', interactions: 'Interaction record', documents: 'Onboarding record' };
const targetLabel = entry => {
    if (entry.entityId === 'audit_log' || entry.entityId === 'audit:list') return 'Audit trail';
    const description = readDescription(entry);
    if (description) return description.target;
    if (ingestionTarget(entry)) return ingestionTarget(entry);
    if (transactionReadTarget(entry)) return transactionReadTarget(entry);
    if (onboardingTarget(entry)) return onboardingTarget(entry);
    if (entry.service !== 'users') return entry.entityId.endsWith(':list') ? 'Record list' : recordNames[entry.service] || 'Record';
    return entry.entityId === 'users:list' ? 'User directory' : entry.entityId.startsWith('auth:') ? 'Authentication event' : 'User record';
};
const serviceLabel = id => auditService(id)?.label ?? id;
const errorMessage = (error, service) => error.status === 401 ? 'Your session ended. Sign in again to view audit records.' :
    error.status === 403 ? 'You do not have permission to view these audit records.' :
    error.details?.length ? error.details.map(item => `${item.field}: ${item.issue}`).join('. ') :
    service ? `${serviceLabel(service)} audit records unavailable. Please retry.` : 'Unable to load audit records. Please retry.';

export function AuditPage() {
    const { currentUser } = useStore();
    if (!currentUser || !['admin', 'root_admin'].includes(currentUser.role)) return <Empty label="Audit records are available to administrators only." />;
    return <AuditDirectory key={`${currentUser.id}:${currentUser.role}`} />;
}

function AuditDirectory() {
    const [draft, setDraft] = useState(blankFilters);
    const [filters, setFilters] = useState(blankFilters);
    // Like the other filters, the chosen service applies on "Apply filters".
    const [draftService, setDraftService] = useState(ALL);
    const [service, setService] = useState(ALL);
    const [page, setPage] = useState(1);
    const [reload, setReload] = useState(0);
    const [response, setResponse] = useState(null);
    const [error, setError] = useState('');
    const [selected, setSelected] = useState(null);
    const combinedCache = useRef(null);
    // Page changes reuse the buffer; filters, service changes and Refresh start fresh.
    const collectionKey = `${service}:${auditQuery(filters)}:${reload}`;
    const requestKey = `${collectionKey}:${page}`;
    const data = response?.key === requestKey ? response.data : null;
    const [finishedKey, setFinishedKey] = useState(null);
    const loading = finishedKey !== requestKey;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setError(''); setSelected(null);
        const previous = combinedCache.current?.key === collectionKey ? combinedCache.current.data : undefined;
        const load = service === ALL
            ? listAllAudit(filters, page, { previous, signal }).then(state => {
                const failures = Object.values(state.services).filter(item => item.failed);
                // Only a total failure fails the page; otherwise the others still show.
                if (failures.length === AUDIT_SERVICES.length && !state.totalItems) throw failures[0].error;
                return state;
            })
            : listServiceAudit(service, filters, page, { signal });
        load.then(data => {
            if (signal.aborted) return;
            if (service === ALL) combinedCache.current = { key: collectionKey, data };
            setResponse({ key: requestKey, data });
        })
            .catch(error => { if (!signal.aborted) { setResponse(null); setError(errorMessage(error, service || undefined)); } })
            .finally(() => { if (!signal.aborted) setFinishedKey(requestKey); });
        return () => { controller.abort(); };
    }, [requestKey]); // requestKey covers service, filters, page and reload
    // Changing a filter or the service starts every service again from its first page.
    function restart(nextFilters = filters, nextService = service) {
        setFilters(nextFilters); setService(nextService); setPage(1); setSelected(null);
        setReload(value => value + 1);
    }
    function change(field, value) { setDraft(previous => ({ ...previous, [field]: value })); }
    const all = service === ALL;
    const rows = data?.items ?? [];
    const unavailable = all && data ? AUDIT_SERVICES.filter(item => data.services[item.id]?.failed) : [];
    const totalPages = Math.max(1, Math.ceil((data?.totalItems ?? 0) / AUDIT_PAGE_SIZE));
    return <div className="enter space-y-4">
        <p className="text-sm text-fg-dim">Audit records from every service: users, clients, transactions, scoring, interactions and documents. Each service keeps its own audit log; choose one service or view them together. Admins and Root Admins can view all records.</p>
        <Panel title="Audit Trail" right={<Button size="sm" disabled={loading} onClick={() => restart()}>Refresh</Button>}>
            <form className="p-4 flex flex-wrap items-end gap-3 border-b border-line" onSubmit={event => { event.preventDefault(); restart({ ...draft }, draftService); }}>
                {/* Field's styling by hand: the warning button can't sit inside a <label>. */}
                <div>
                    <div className="flex items-center gap-1.5 mb-1.5">
                        <label htmlFor="audit-service" className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim">Service</label>
                        {!loading && unavailable.length > 0 && <UnavailableServices services={unavailable} />}
                    </div>
                    <Select id="audit-service" value={draftService} onChange={event => setDraftService(event.target.value)}>
                        <option value={ALL}>All services</option>{AUDIT_SERVICES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                    </Select>
                </div>
                <Field label="Action"><Select value={draft.crudAction} onChange={event => change('crudAction', event.target.value)}>
                    <option value="">All actions</option>{['Create', 'Read', 'Update', 'Delete'].map(action => <option key={action}>{action}</option>)}
                </Select></Field>
                <Field label="Actor ID"><Input value={draft.agentId} maxLength={255} onChange={event => change('agentId', event.target.value)} placeholder="Exact actor ID" /></Field>
                <Field label="Target ID"><Input value={draft.entityId} maxLength={255} onChange={event => change('entityId', event.target.value)} placeholder="Exact target ID" /></Field>
                {/* P15-03: the filter needs the exact field name, so suggest the ones the chosen service records. */}
                <Field label="Changed field"><Input value={draft.attributeName} list="audit-field-names" autoComplete="off" onChange={event => change('attributeName', event.target.value)} placeholder="Type or pick a field" title="Matches the exact field name. Start typing to see the fields this service records." /></Field>
                <datalist id="audit-field-names">{auditFieldSuggestions(draftService).map(name => <option key={name} value={name}>{fieldName(name)}</option>)}</datalist>
                <Field label="From"><Input type="date" value={draft.from} max={draft.to || undefined} onChange={event => change('from', event.target.value)} /></Field>
                <Field label="Through"><Input type="date" value={draft.to} min={draft.from || undefined} onChange={event => change('to', event.target.value)} /></Field>
                <Field label="Directory/list reads"><Select value={String(draft.includeListReads)} onChange={event => change('includeListReads', event.target.value === 'true')}>
                    <option value="false">Hide directory/list reads</option><option value="true">Include directory/list reads</option>
                </Select></Field>
                <Field label="Audit trail reads"><Select value={String(draft.includeAuditReads)} onChange={event => change('includeAuditReads', event.target.value === 'true')}>
                    <option value="false">Hide audit trail reads</option><option value="true">Include audit trail reads</option>
                </Select></Field>
                <Button type="submit" disabled={loading}>Apply filters</Button>
                <Button type="button" variant="ghost" onClick={() => { setDraft(blankFilters); setDraftService(ALL); restart(blankFilters, ALL); }}>Clear</Button>
            </form>
            {!loading && error && <div role="alert" className="p-4 text-danger flex items-center justify-between gap-3">{error}<Button size="sm" onClick={() => restart()}>Retry</Button></div>}
            {loading ? <div role="status" className="p-6 text-fg-dim">Loading audit records…</div> : data && <>
                <div className="overflow-x-auto">
                    <table className="w-full text-[13px]">
                        <thead><tr className="text-left font-mono text-[10px] uppercase text-fg-faint border-b border-line">
                            {['Timestamp', 'Service', 'Actor', 'Action / Event', 'Target', 'Details'].map(label => <th key={label} className="px-4 py-3 font-normal">{label}</th>)}
                        </tr></thead>
                        <tbody>{rows.length === 0 ? <tr><td colSpan={6}><Empty label="No audit records match these filters." /></td></tr> : rows.map(entry => <tr key={`${entry.service}:${entry.logId}`} className="border-b border-line-soft align-top">
                            <td className="px-4 py-3 whitespace-nowrap text-fg-dim"><time dateTime={entry.dateTime}>{time(entry.dateTime)}</time></td>
                            <td className="px-4 py-3"><Badge>{serviceLabel(entry.service)}</Badge></td>
                            <td className="px-4 py-3"><AuditActor entry={entry} /></td>
                            <td className="px-4 py-3"><Badge tone="cyan">{entry.crudAction}</Badge><div className={`mt-1${ingestionTarget(entry) ? ' max-w-[16rem] break-words' : ''}`}>{auditSummary(entry)}</div>{auditOutcome(entry) && <div className={auditOutcome(entry) === 'Failure' ? 'text-danger' : 'text-fg-dim'}>{auditOutcome(entry)}</div>}</td>
                            <td className="px-4 py-3"><div>{targetLabel(entry)}</div><div className="font-mono text-[10px] text-fg-faint break-all">{entry.entityId}</div></td>
                            <td className="px-4 py-3"><Button size="sm" onClick={() => setSelected(entry)} aria-label={`View audit record ${entry.logId}`}>View record</Button></td>
                        </tr>)}</tbody>
                    </table>
                </div>
                <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-fg-dim">Page {data.page} of {totalPages} · {AUDIT_PAGE_SIZE} per page · {data.totalItems ? (data.page - 1) * AUDIT_PAGE_SIZE + 1 : 0}–{Math.min(data.page * AUDIT_PAGE_SIZE, data.totalItems)} of {data.totalItems} {unavailable.length ? 'available records (partial results)' : 'records'} · newest first</span>
                    <nav aria-label="Audit trail pagination" className="flex gap-2">
                        <Button size="sm" disabled={data.page <= 1} onClick={() => { setSelected(null); setPage(data.page - 1); }}>Previous</Button>
                        <Button size="sm" disabled={data.page >= totalPages} onClick={() => { setSelected(null); setPage(data.page + 1); }}>Next</Button>
                    </nav>
                </div>
            </>}
        </Panel>
        <p className="text-xs text-fg-faint">Directory/list reads and audit trail reads are hidden by default; include them using the filters above. All audit entries remain saved. Times use your local timezone. Actor names and roles reflect current user profiles; unavailable names appear as Unknown actor. IDs are shown as recorded. New records can shift results between pages. User-service Cognito records can arrive several minutes after an event; an unconfirmed outcome is not proof of success.</p>
        {selected && <Modal title="Audit Record" onClose={() => setSelected(null)} wide centered viewport={Boolean(ingestionDetails(selected))}>
            <div className="grid sm:grid-cols-2 gap-x-6">
                <KeyVal k="Record ID" v={selected.logId} /><KeyVal k="Recorded time (UTC)" v={selected.dateTime} />
                <KeyVal k="Service" v={serviceLabel(selected.service)} /><KeyVal k="Action" v={selected.crudAction} />
                <KeyVal k="Actor" mono={false} v={<AuditActor entry={selected} />} /><KeyVal k="Target" v={`${targetLabel(selected)} · ${selected.entityId}`} />
                {ingestionDetails(selected) ? <div className="sm:col-span-2"><KeyVal k="Event" v={auditSummary(selected)} /></div> : <KeyVal k="Event" v={auditSummary(selected)} />}
            </div>
            {ingestionDetails(selected) ? <IngestionDetails details={ingestionDetails(selected)} entry={selected} /> : selected.attributeName ? <div className="mt-4">
                <h3 className="text-sm mb-2">Changed field: {selected.attributeName}</h3>
                <div className="grid sm:grid-cols-2 gap-4"><RecordedValue label="Before" value={selected.beforeValue} /><RecordedValue label="After" value={selected.afterValue} /></div>
            </div> : <div className="mt-4 grid sm:grid-cols-2 gap-4"><RecordedValue label="Before" value={selected.beforeValue} /><RecordedValue label="Recorded details" value={selected.afterValue} /></div>}
        </Modal>}
    </div>;
}

function AuditActor({ entry }) {
    const name = actorLabel(entry);
    const role = entry.actor?.name === name ? entry.actor.role : null;
    return <span className="block space-y-1">
        <span className="flex flex-wrap items-center gap-2">
            <span><span className="text-fg-dim">Name:</span> {name}</span>
            {role && <Badge tone="cyan">{role}</Badge>}
        </span>
        <span className="block font-mono text-[10px] text-fg-dim break-all">
            {name === 'System' || entry.agentId === 'unknown:cognito' ? 'Actor ID' : 'User ID'}: {entry.agentId}
        </span>
    </span>;
}

// A small warning icon beside the Service label; its popup lists the services that could not be read.
function UnavailableServices({ services }) {
    const [open, setOpen] = useState(false);
    const box = useRef(null);
    useEffect(() => {
        if (!open) return;
        const outside = event => { if (!box.current?.contains(event.target)) setOpen(false); };
        const escape = event => { if (event.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', escape);
        return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
    }, [open]);
    const count = `${services.length} ${services.length === 1 ? 'service' : 'services'} unavailable`;
    return <div ref={box} className="relative flex">
        <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-label={count} title={count}
            className="flex items-center text-amber hover:text-fg cursor-pointer">
            <svg viewBox="0 0 24 24" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4" /><path d="M12 17h.01" />
            </svg>
        </button>
        {open && <div role="dialog" aria-label="Unavailable services" className="absolute left-0 top-full mt-1 z-20 w-64 border border-line bg-panel shadow-lg p-3 space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-fg-faint">Audit records unavailable</div>
            <ul className="space-y-1 text-[13px] text-amber">{services.map(item => <li key={item.id}>{item.label}</li>)}</ul>
            <p className="text-xs text-fg-dim">Records from the other services are shown. Refresh to try again.</p>
        </div>}
    </div>;
}

// Ingestion batches and requests, written out instead of as JSON. The raw record stays one click away.
function IngestionDetails({ details, entry }) {
    if (details.kind === 'request') return <div className="mt-3 space-y-3">
        <div className="grid sm:grid-cols-2 gap-x-6"><KeyVal k="Requested by" v={details.triggeredBy ?? '—'} /></div>
        <details><summary className="text-xs uppercase text-fg-dim cursor-pointer">Raw record</summary><div className="mt-2"><RecordedValue label="Recorded details" value={entry.afterValue} /></div></details>
    </div>;
    const clock = value => value ? time(value) : '—';
    const fileName = details.file ? details.file.split('/').pop() : null;
    const Cell = ({ k, children, span = '' }) => <div className={`py-1.5 border-b border-line-soft ${span}`}>
        <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-fg-faint">{k}</div>
        <div className="text-[13px] text-fg break-words">{children}</div>
    </div>;
    return <div className="mt-3 space-y-3">
        <div className="grid sm:grid-cols-3 gap-x-6">
            <Cell k="File" span="sm:col-span-2"><span className="font-mono break-all" title={details.file ?? undefined}>{fileName ?? '—'}</span></Cell>
            <Cell k="Status">{details.status}</Cell>
        </div>
        <div className="grid sm:grid-cols-[auto_auto_1fr] gap-x-8 [&>div]:whitespace-nowrap">
            <Cell k="Started">{clock(details.startTime)}</Cell>
            <Cell k="Ended">{clock(details.endTime)}{details.seconds === null ? '' : ` (${details.seconds}s)`}</Cell>
            <Cell k="Records">{details.processed} processed · {details.accepted} accepted · {details.rejected} rejected</Cell>
        </div>
        {details.error && <div className="-mt-3"><Cell k="Error">{details.error}</Cell></div>}
        {details.rejected > 0 && <section>
            <h3 className="text-xs uppercase text-fg-dim mb-1.5">Rejected records{details.truncated ? ` (first ${details.rejections.length} of ${details.rejected})` : ''}</h3>
            {details.rejections.length === 0 ? <p className="text-xs text-fg-dim">No reasons were recorded in this entry.</p> :
                <div className="border border-line max-h-44 overflow-auto"><table className="w-full text-xs">
                    <thead><tr className="text-left text-fg-faint border-b border-line"><th className="px-3 py-1.5 font-normal w-12">Row</th><th className="px-3 py-1.5 font-normal whitespace-nowrap">IDs</th><th className="px-3 py-1.5 font-normal">Reasons</th></tr></thead>
                    <tbody>{details.rejections.map((item, index) => <tr key={index} className="border-b border-line-soft align-top">
                        <td className="px-3 py-1.5 tnum">{item.row}</td>
                        <td className="px-3 py-1.5 font-mono text-[10px] whitespace-nowrap leading-4">
                            <div><span className="text-fg-faint">Txn </span>{item.transactionId ?? '—'}</div>
                            <div><span className="text-fg-faint">Acct </span>{item.accountId ?? '—'}</div>
                        </td>
                        <td className="px-3 py-1.5">{(item.reasons ?? []).map((reason, i) => <div key={i}>{reason}</div>)}</td>
                    </tr>)}</tbody>
                </table></div>}
        </section>}
        <details><summary className="text-xs uppercase text-fg-dim cursor-pointer">Raw record</summary><div className="mt-2"><RecordedValue label="Recorded details" value={entry.afterValue} /></div></details>
    </div>;
}

function RecordedValue({ label, value }) {
    const parsed = parsedValue(value);
    return <section><h3 className="text-xs uppercase text-fg-dim mb-2">{label}</h3>
        <pre className="text-xs text-fg whitespace-pre-wrap break-words border border-line bg-ink p-3 max-h-80 overflow-auto">{displayValue(parsed)}</pre>
    </section>;
}
