import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { Panel, Button, Field, Input, Select, Textarea, Badge, Modal, Empty, KeyVal } from './ui';
import * as api from './api/users.js';
import { canManageUser } from './client-access.js';
import { loadCreation, saveCreation, clearCreation, advanceCreation, canCorrectCreation } from './api/admin-creation.js';

const fullName = user => `${user.firstName} ${user.lastName}`;
const errorMessage = error => {
    if (error.status === 401) return 'Your session ended. Sign in again to continue.';
    if (error.details?.length) return error.details.map(item => `${item.field}: ${item.issue}`).join('. ');
    if (error.name === 'TypeError' || error.name === 'TimeoutError') return 'Unable to reach the service. Check your connection and retry.';
    return error.message || 'The request failed. Please try again.';
};
function ErrorNotice({ message }) {
    return message ? <div role="alert" className="border border-danger/40 bg-danger-dim/40 px-4 py-3 text-sm text-danger">{message}</div> : null;
}
function Status({ user }) {
    return <Badge tone={user.status === 'Active' ? 'signal' : user.status === 'PendingRegistration' ? 'amber' : 'danger'} dot>
        {user.status === 'PendingRegistration' ? 'Pending registration' : user.status}
    </Badge>;
}

export function ManagedUsersPage({ role }) {
    const { currentUser } = useStore();
    const permitted = role === 'Admin' ? currentUser?.role === 'root_admin' : ['root_admin', 'admin'].includes(currentUser?.role);
    if (!permitted) return <ErrorNotice message={role === 'Admin' ? 'Only the Root Admin can manage Admin accounts.' : 'Sign in as an Admin to manage your own Agents.'} />;
    return <UserDirectory key={`${currentUser.id}:${role}`} actor={currentUser} actorId={currentUser.id} role={role} />;
}

function UserDirectory({ actor, actorId, role }) {
    const canCreate = role === 'Admin' ? actor.role === 'root_admin' : actor.role === 'admin';
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [status, setStatus] = useState('');
    const [searchText, setSearchText] = useState('');
    const [search, setSearch] = useState('');
    const [reload, setReload] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [selected, setSelected] = useState(null);
    const [showCreate, setShowCreate] = useState(false);
    const [notice, setNotice] = useState('');
    const pageSize = 20;
    // Wait for typing to stop, so one search sends one request.
    useEffect(() => {
        const timer = setTimeout(() => { setSearch(searchText.trim()); setPage(1); }, 300);
        return () => clearTimeout(timer);
    }, [searchText]);
    useEffect(() => {
        let cancelled = false;
        setLoading(true); setError(''); setItems([]);
        const query = new URLSearchParams({ role, page: String(page), pageSize: String(pageSize), ...(status && { status }), ...(search && { search }) });
        api.listUsers(query.toString()).then(result => {
            if (cancelled) return;
            const lastPage = Math.max(1, Math.ceil(result.totalItems / pageSize));
            if (page > lastPage) { setPage(lastPage); return; }
            setItems(result.items); setTotal(result.totalItems);
        }).catch(err => { if (!cancelled) setError(errorMessage(err)); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [page, status, search, reload, role]);
    const created = useCallback(user => {
        setShowCreate(false);
        setNotice(`${fullName(user)}'s ${role} account was created. Cognito accepted the invitation email request for ${user.email}; ask them to check their inbox and spam folder. The account stays pending registration until their first successful sign-in.`);
        setStatus(''); setSearchText(''); setSearch(''); setPage(1); setReload(value => value + 1);
    }, [role]);
    const changed = user => {
        setSelected(user);
        setReload(value => value + 1);
    };
    return <div className="enter space-y-4">
        {notice && <div role="status" className="border border-signal/40 px-4 py-3 text-sm text-signal">{notice}</div>}
        {/* Keep the request tracker mounted when viewing details or closing its form. */}
        {canCreate && <UserInvitation role={role} actorId={actorId} open={showCreate} onOpen={() => setShowCreate(true)} onClose={() => setShowCreate(false)} onCreated={created} />}
        {selected ? <UserDetails canEdit={canManageUser(actor, selected)} key={selected.userId} user={selected} onChange={changed} onBack={() => { setSelected(null); setReload(value => value + 1); }} /> :
            <Panel title={`${role}s`} right={canCreate && <Button size="sm" variant="primary" onClick={() => setShowCreate(true)}>+ New {role}</Button>}>
                <div className="p-4 flex items-end justify-between gap-4">
                    <div className="flex flex-wrap items-end gap-4">
                    <div className="w-72"><Field label={`Search ${role}s`}><Input type="search" placeholder="name / email…" maxLength={100} value={searchText} onChange={event => setSearchText(event.target.value)} /></Field></div>
                    <Field label="Account Status"><Select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}>
                        <option value="">All</option><option value="PendingRegistration">Pending registration</option><option value="Active">Active</option><option value="Disabled">Disabled</option>
                    </Select></Field>
                    </div>
                    <Button size="sm" disabled={loading} onClick={() => setReload(value => value + 1)}>Refresh</Button>
                </div>
                {loading ? <p role="status" className="p-5 text-fg-dim">Loading {role}s…</p> : error ? <div className="p-4"><ErrorNotice message={error} /></div> : <>
                    <div className="overflow-x-auto"><table className="w-full text-sm">
                        <thead><tr className="text-left text-fg-faint border-b border-line"><th className="p-4">Name</th><th className="p-4">Email</th><th className="p-4">Status</th><th className="p-4"><span className="sr-only">Actions</span></th></tr></thead>
                        <tbody>{items.map(user => <tr key={user.userId} className="border-b border-line-soft">
                            <td className="p-4">{fullName(user)}</td><td className="p-4 break-all">{user.email}</td><td className="p-4"><Status user={user} /></td>
                            <td className="p-4"><Button size="sm" onClick={() => setSelected(user)} aria-label={`View ${fullName(user)}`}>View</Button></td>
                        </tr>)}</tbody>
                    </table></div>
                    {!items.length && <Empty label={status ? `No ${role}s match this status` : `No ${role} accounts yet`} />}
                    <div className="p-4 flex items-center justify-between gap-3 text-sm text-fg-dim">
                        <span>{total} {role}s · Page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span>
                        <div className="flex gap-2"><Button size="sm" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</Button>
                            <Button size="sm" disabled={page * pageSize >= total} onClick={() => setPage(value => value + 1)}>Next</Button></div>
                    </div>
                </>}
            </Panel>}
    </div>;
}

function UserInvitation({ actorId, role, open, onOpen, onClose, onCreated }) {
    const [initial] = useState(() => {
        try { return { draft: loadCreation(sessionStorage, actorId, role), error: '' }; }
        catch (err) { return { draft: null, error: errorMessage(err) }; }
    });
    const [draft, setDraft] = useState(initial.draft);
    const [form, setForm] = useState(initial.draft?.input || { firstName: '', lastName: '', email: '' });
    const [error, setError] = useState(initial.error);
    const [busy, setBusy] = useState(false);
    const [polls, setPolls] = useState(0);
    const inFlight = useRef(false);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const advance = useCallback(async request => {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setError('');
        try {
            const result = await advanceCreation(api, request);
            if (result.user) {
                clearCreation(sessionStorage, actorId, role);
                if (mounted.current) {
                    setDraft(null); setForm({ firstName: '', lastName: '', email: '' }); setPolls(0);
                    onCreated(result.user);
                }
            } else {
                saveCreation(sessionStorage, actorId, result.draft);
                if (mounted.current) setDraft(result.draft);
            }
        } catch (err) {
            if (mounted.current) {
                if (canCorrectCreation(err, request)) {
                    clearCreation(sessionStorage, actorId, role); setDraft(null);
                }
                setError(errorMessage(err));
            }
        } finally {
            inFlight.current = false;
            if (mounted.current) setBusy(false);
        }
    }, [actorId, role, onCreated]);
    useEffect(() => {
        if (!draft?.jobId || busy || error || polls >= 12) return;
        const timer = setTimeout(() => { setPolls(value => value + 1); void advance(draft); }, 5000);
        return () => clearTimeout(timer);
    }, [draft, busy, error, polls, advance]);
    const submit = event => {
        event.preventDefault();
        if (inFlight.current || busy || initial.error) return;
        if (draft) { setPolls(0); void advance(draft); return; }
        const input = { firstName: form.firstName.trim(), lastName: form.lastName.trim(), email: form.email.trim().toLowerCase(), role };
        if (!input.firstName || !input.lastName) { setError('Enter both first and last name.'); return; }
        const request = { key: crypto.randomUUID(), input };
        try { saveCreation(sessionStorage, actorId, request); }
        catch { setError('Allow session storage in this browser before creating an account, so interrupted requests can be safely retried.'); return; }
        setDraft(request); setPolls(0); void advance(request);
    };
    return <>
        {(draft || initial.error) && <div role="status" className="border border-amber/40 p-4 text-sm space-y-2">
            <p>{initial.error || `Account creation for ${draft.input.email} is not yet confirmed. ${busy ? 'Checking…' : 'You can return to this request to check its status.'}`}</p>
            <Button size="sm" onClick={onOpen}>View creation request</Button>
        </div>}
        {open && <Modal title={`Create ${role}`} onClose={busy ? () => {} : onClose} centered>
            <form className="space-y-4" onSubmit={submit}>
                <ErrorNotice message={error} />
                <fieldset disabled={busy || !!draft || !!initial.error} className="space-y-4">
                    <div className="grid sm:grid-cols-2 gap-4">{['firstName', 'lastName'].map((key, index) => <Field key={key} label={index ? 'Last Name' : 'First Name'}>
                        <Input required maxLength={100} value={form[key]} onChange={event => setForm(value => ({ ...value, [key]: event.target.value }))} />
                    </Field>)}</div>
                    <Field label="Email"><Input type="email" required maxLength={254} value={form.email} onChange={event => setForm(value => ({ ...value, email: event.target.value }))} /></Field>
                </fieldset>
                <p className="text-sm text-fg-dim">The {role} will receive a temporary password by email and set up their own password and authenticator.</p>
                {draft && <p role="status" className="text-sm text-fg-dim">{draft.jobId ? 'Creation is processing. You can close this form while we check its progress. If it takes longer, check again later.' : 'The outcome has not been confirmed. Retry the same request before starting another.'}</p>}
                <div className="flex justify-end gap-2"><Button type="button" disabled={busy} onClick={onClose}>Close</Button>
                    <Button type="submit" variant="primary" disabled={busy || !!initial.error}>{busy ? 'Checking…' : draft?.jobId ? 'Check Status' : draft ? 'Retry Same Request' : `Create ${role}`}</Button></div>
            </form>
        </Modal>}
    </>;
}

function UserDetails({ user, canEdit, onChange, onBack }) {
    const [mode, setMode] = useState(null);
    const [form, setForm] = useState({ firstName: user.firstName, lastName: user.lastName });
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const inFlight = useRef(false);
    const open = next => { setError(''); setNotice(''); setForm({ firstName: user.firstName, lastName: user.lastName }); setReason(''); setMode(next); };
    const submit = async event => {
        event.preventDefault();
        if (inFlight.current || !canEdit) return;
        if (mode === 'disable' && !reason.trim()) { setError('Enter a reason for disabling this account.'); return; }
        if (mode === 'edit' && (!form.firstName.trim() || !form.lastName.trim())) { setError('Enter both first and last name.'); return; }
        inFlight.current = true; setBusy(true); setError('');
        try {
            const result = mode === 'disable' ? await api.disableUser(user.userId, reason.trim()) :
                await api.updateUser(user.userId, { firstName: form.firstName.trim(), lastName: form.lastName.trim() });
            onChange(result); setMode(null);
            setNotice(mode === 'disable' ? 'Account disabled. CRM access has been revoked.' : `${user.role} details saved.`);
        } catch (err) { setError(errorMessage(err)); }
        finally { inFlight.current = false; setBusy(false); }
    };
    return <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={onBack}>← All {user.role}s</Button>
        {notice && <p role="status" className="text-signal text-sm">{notice}</p>}
        {!canEdit && <p className="text-sm text-fg-dim">You can view this Agent. Only the Admin who created the account can edit or disable it.</p>}
        <Panel title={`${user.role} Details`} right={canEdit && <div className="flex gap-2">
            <Button size="sm" onClick={() => open('edit')}>Edit Details</Button>
            {user.status !== 'Disabled' && <Button size="sm" variant="danger" onClick={() => open('disable')}>Disable Account</Button>}
        </div>}>
            <div className="grid sm:grid-cols-2 gap-x-8 p-5">
                <KeyVal k="Name" v={fullName(user)} mono={false} /><KeyVal k="Email" v={user.email} />
                <KeyVal k="Role" v={user.role} /><KeyVal k="Status" v={<Status user={user} />} />
                <KeyVal k="User ID" v={user.userId} /><KeyVal k="Created" v={new Date(user.createdAt).toLocaleString()} />
                <KeyVal k="Authenticator setup" v={user.mfaEnabled ? 'Confirmed at sign-in' : 'No completed CRM sign-in recorded'} mono={false} />
            </div>
            {user.disabledReason && <p className="border-t border-line p-5 text-sm break-words">Disabled reason: {user.disabledReason}</p>}
        </Panel>
        {mode && canEdit && <Modal title={mode === 'edit' ? `Edit ${user.role} Details` : `Disable ${user.role}`} onClose={busy ? () => {} : () => setMode(null)} centered>
            <form className="space-y-4" onSubmit={submit}>
                <ErrorNotice message={error} />
                {mode === 'edit' ? <fieldset disabled={busy} className="space-y-4">
                    {['firstName', 'lastName'].map((key, index) => <Field key={key} label={index ? 'Last Name' : 'First Name'}><Input required maxLength={100} value={form[key]} onChange={event => setForm(value => ({ ...value, [key]: event.target.value }))} /></Field>)}
                    <p className="text-sm text-fg-dim">Email: {user.email}. The sign-in email and role cannot be changed here.</p>
                </fieldset> : <>
                    <p className="text-sm">Disable {fullName(user)}'s access? Their account and audit records will be retained.</p>
                    <Field label="Reason"><Textarea required maxLength={1000} disabled={busy} value={reason} onChange={event => setReason(event.target.value)} /></Field>
                </>}
                <div className="flex justify-end gap-2"><Button type="button" disabled={busy} onClick={() => setMode(null)}>Cancel</Button>
                    <Button type="submit" disabled={busy} variant={mode === 'disable' ? 'danger' : 'primary'}>{busy ? 'Saving…' : mode === 'disable' ? 'Disable Account' : 'Save Changes'}</Button></div>
            </form>
        </Modal>}
    </div>;
}
