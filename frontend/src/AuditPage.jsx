import React, { useEffect, useState } from 'react';
import { useStore } from './store';
import { Panel, Button, Field, Input, Select, Badge, Modal, Empty, KeyVal } from './ui';
import { listAudit } from './api/users.js';
import { listClientAudit } from './api/clients.js';
import { listOnboardingAudit } from './api/onboarding.js';
import { parsedValue, displayValue, auditSummary, auditOutcome, auditQuery, AUDIT_SOURCES, auditActorLabel, auditTargetLabel } from './api/audit-view.js';

const blankFilters = { crudAction: '', agentId: '', entityId: '', attributeName: '', from: '', to: '', includeAuditReads: false };
const time = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
// One audit-logs endpoint per service (IDT-125), all served by shared listAuditLogs().
const LIST_AUDIT = { users: listAudit, clients: listClientAudit, documents: listOnboardingAudit };
const errorMessage = error => error.status === 401 ? 'Your session ended. Sign in again to view audit records.' :
    error.status === 403 ? 'You do not have permission to view these audit records.' :
    error.details?.length ? error.details.map(item => `${item.field}: ${item.issue}`).join('. ') :
    'Unable to load audit records. Please retry.';

export function AuditPage() {
    const { currentUser } = useStore();
    if (!currentUser || !['admin', 'root_admin'].includes(currentUser.role)) return <Empty label="Audit records are available to administrators only." />;
    return <AuditDirectory key={`${currentUser.id}:${currentUser.role}`} />;
}

function AuditDirectory() {
    const [source, setSource] = useState('users');
    const [draft, setDraft] = useState(blankFilters);
    const [filters, setFilters] = useState(blankFilters);
    const [page, setPage] = useState(1);
    const [reload, setReload] = useState(0);
    const [response, setResponse] = useState(null);
    const [error, setError] = useState('');
    const [selected, setSelected] = useState(null);
    const query = auditQuery(filters, page);
    const requestKey = `${source}:${query}:${reload}`;
    const data = response?.key === requestKey ? response.data : null;
    const [finishedKey, setFinishedKey] = useState(null);
    const loading = finishedKey !== requestKey;
    useEffect(() => {
        let cancelled = false;
        setError(''); setSelected(null);
        LIST_AUDIT[source](query).then(data => { if (!cancelled) setResponse({ key: requestKey, data }); })
            .catch(error => { if (!cancelled) { setResponse(null); setError(errorMessage(error)); } })
            .finally(() => { if (!cancelled) setFinishedKey(requestKey); });
        return () => { cancelled = true; };
    }, [source, query, requestKey]);
    function restart(nextFilters = filters) {
        setFilters(nextFilters); setPage(1); setSelected(null);
        setReload(value => value + 1);
    }
    function change(field, value) { setDraft(previous => ({ ...previous, [field]: value })); }
    // Page numbers belong to one service's trail, so switching service starts again at page 1.
    function switchSource(next) { setSource(next); setPage(1); setSelected(null); }
    const actorLabel = entry => auditActorLabel(entry, source);
    const targetLabel = entry => auditTargetLabel(entry, source);
    return <div className="enter space-y-4">
        <p className="text-sm text-fg-dim">{AUDIT_SOURCES[source].description} Admins and Root Admins can view all of these records.</p>
        <Panel title="Audit Trail" right={<Button size="sm" disabled={loading} onClick={() => restart()}>Refresh</Button>}>
            <form className="p-4 flex flex-wrap items-end gap-3 border-b border-line" onSubmit={event => { event.preventDefault(); restart({ ...draft }); }}>
                <Field label="Records"><Select value={source} disabled={loading} onChange={event => switchSource(event.target.value)}>
                    {Object.entries(AUDIT_SOURCES).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
                </Select></Field>
                <Field label="Action"><Select value={draft.crudAction} onChange={event => change('crudAction', event.target.value)}>
                    <option value="">All actions</option>{['Create', 'Read', 'Update', 'Delete'].map(action => <option key={action}>{action}</option>)}
                </Select></Field>
                <Field label="Actor ID"><Input value={draft.agentId} maxLength={255} onChange={event => change('agentId', event.target.value)} placeholder="Exact actor ID" /></Field>
                <Field label="Target ID"><Input value={draft.entityId} maxLength={255} onChange={event => change('entityId', event.target.value)} placeholder="Exact target ID" /></Field>
                <Field label="Changed field"><Input value={draft.attributeName} onChange={event => change('attributeName', event.target.value)} placeholder="Exact field name" /></Field>
                <Field label="From"><Input type="date" value={draft.from} max={draft.to || undefined} onChange={event => change('from', event.target.value)} /></Field>
                <Field label="Through"><Input type="date" value={draft.to} min={draft.from || undefined} onChange={event => change('to', event.target.value)} /></Field>
                <Field label="Audit trail reads"><Select value={String(draft.includeAuditReads)} onChange={event => change('includeAuditReads', event.target.value === 'true')}>
                    <option value="false">Hide general audit reads</option><option value="true">Include general audit reads</option>
                </Select></Field>
                <Button type="submit" disabled={loading}>Apply filters</Button>
                <Button type="button" variant="ghost" onClick={() => { setDraft(blankFilters); restart(blankFilters); }}>Clear</Button>
            </form>
            {!loading && error && <div role="alert" className="p-4 text-danger flex items-center justify-between gap-3">{error}<Button size="sm" onClick={() => restart()}>Retry</Button></div>}
            {loading ? <div role="status" className="p-6 text-fg-dim">Loading audit records…</div> : data && <>
                <div className="overflow-x-auto">
                    <table className="w-full text-[13px]">
                        <thead><tr className="text-left font-mono text-[10px] uppercase text-fg-faint border-b border-line">
                            {['Timestamp', 'Actor', 'Action / Event', 'Target', 'Details'].map(label => <th key={label} className="px-4 py-3 font-normal">{label}</th>)}
                        </tr></thead>
                        <tbody>{data.items.length === 0 ? <tr><td colSpan={5}><Empty label="No audit records match these filters." /></td></tr> : data.items.map(entry => <tr key={entry.logId} className="border-b border-line-soft align-top">
                            <td className="px-4 py-3 whitespace-nowrap text-fg-dim"><time dateTime={entry.dateTime}>{time(entry.dateTime)}</time></td>
                            <td className="px-4 py-3"><div>{actorLabel(entry)}</div><div className="font-mono text-[10px] text-fg-faint break-all">{entry.agentId}</div></td>
                            <td className="px-4 py-3"><Badge tone="cyan">{entry.crudAction}</Badge><div className="mt-1">{auditSummary(entry)}</div>{auditOutcome(entry) && <div className={auditOutcome(entry) === 'Failure' ? 'text-danger' : 'text-fg-dim'}>{auditOutcome(entry)}</div>}</td>
                            <td className="px-4 py-3"><div>{targetLabel(entry)}</div><div className="font-mono text-[10px] text-fg-faint break-all">{entry.entityId}</div></td>
                            <td className="px-4 py-3"><Button size="sm" onClick={() => setSelected(entry)} aria-label={`View audit record ${entry.logId}`}>View record</Button></td>
                        </tr>)}</tbody>
                    </table>
                </div>
                <div className="p-4 flex items-center justify-between gap-3">
                    <span className="text-xs text-fg-dim">Page {data.page} · {data.items.length} of {data.totalItems} records · newest first</span>
                    <div className="flex gap-2"><Button size="sm" disabled={page === 1} onClick={() => { setSelected(null); setPage(value => value - 1); }}>Previous</Button>
                        <Button size="sm" disabled={data.page * data.pageSize >= data.totalItems} onClick={() => { setSelected(null); setPage(value => value + 1); }}>Next</Button></div>
                </div>
            </>}
        </Panel>
        <p className="text-xs text-fg-faint">Times use your local timezone. IDs are shown as recorded. New records can shift results between pages.{source === 'users' && ' Cognito records can arrive several minutes after an event; an unconfirmed outcome is not proof of success.'}</p>
        {selected && <Modal title="Audit Record" onClose={() => setSelected(null)} wide centered>
            <div className="grid sm:grid-cols-2 gap-x-6">
                <KeyVal k="Record ID" v={selected.logId} /><KeyVal k="Recorded time (UTC)" v={selected.dateTime} />
                <KeyVal k="Actor" v={`${actorLabel(selected)} · ${selected.agentId}`} /><KeyVal k="Target" v={`${targetLabel(selected)} · ${selected.entityId}`} />
                <KeyVal k="Action" v={selected.crudAction} /><KeyVal k="Event" v={auditSummary(selected)} />
            </div>
            {selected.attributeName ? <div className="mt-4">
                <h3 className="text-sm mb-2">Changed field: {selected.attributeName}</h3>
                <div className="grid sm:grid-cols-2 gap-4"><RecordedValue label="Before" value={selected.beforeValue} /><RecordedValue label="After" value={selected.afterValue} /></div>
            </div> : <div className="mt-4 grid sm:grid-cols-2 gap-4"><RecordedValue label="Before" value={selected.beforeValue} /><RecordedValue label="Recorded details" value={selected.afterValue} /></div>}
        </Modal>}
    </div>;
}

function RecordedValue({ label, value }) {
    const parsed = parsedValue(value);
    return <section><h3 className="text-xs uppercase text-fg-dim mb-2">{label}</h3>
        <pre className="text-xs text-fg whitespace-pre-wrap break-words border border-line bg-ink p-3 max-h-80 overflow-auto">{displayValue(parsed)}</pre>
    </section>;
}
