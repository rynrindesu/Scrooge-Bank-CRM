import React, { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { Panel, Button, Field, Input, KeyVal, Empty } from './ui';
import { me } from './api/users.js';

function errorText(error) {
    if (error.details?.length) return error.details.map(item => `${item.field}: ${item.issue}`).join('. ');
    if (error.status === 401) return 'Your request was not authorized. Check your current password, or sign in again if your session ended.';
    return error.message || 'The request could not be completed. Please try again.';
}
export function MyProfilePage() {
    const { currentUser } = useStore();
    if (!currentUser) return <Empty label="Sign in to view your profile." />;
    return <Profile key={currentUser.id} />;
}
function Profile() {
    const { updateMyProfile, changeMyPassword } = useStore();
    const [profile, setProfile] = useState(null);
    const [form, setForm] = useState({ firstName: '', lastName: '' });
    const [loading, setLoading] = useState(true);
    const [reload, setReload] = useState(0);
    const [loadError, setLoadError] = useState('');
    const [nameError, setNameError] = useState('');
    const [passwordError, setPasswordError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(null);
    const inFlight = useRef(false);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    useEffect(() => {
        let cancelled = false;
        setLoading(true); setLoadError('');
        me().then(user => {
            if (!cancelled) { setProfile(user); setForm({ firstName: user.firstName, lastName: user.lastName }); }
        }).catch(error => { if (!cancelled) setLoadError(errorText(error)); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [reload]);
    async function saveNames(event) {
        event.preventDefault();
        if (inFlight.current) return;
        const input = { firstName: form.firstName.trim(), lastName: form.lastName.trim() };
        setNotice(''); setNameError('');
        if (!input.firstName || !input.lastName) { setNameError('Enter both first and last name.'); return; }
        inFlight.current = true; setBusy('names');
        try {
            const saved = await updateMyProfile(input);
            if (mounted.current) { setForm(saved); setProfile(previous => ({ ...previous, ...saved })); setNotice('Your profile has been updated.'); }
        } catch (error) { if (mounted.current) setNameError(errorText(error)); }
        finally { inFlight.current = false; if (mounted.current) setBusy(null); }
    }
    async function savePassword(event) {
        event.preventDefault();
        if (inFlight.current) return;
        const element = event.currentTarget;
        const fields = new FormData(element);
        const current = String(fields.get('currentPassword') || '');
        const next = String(fields.get('newPassword') || '');
        const confirmation = String(fields.get('confirmPassword') || '');
        setNotice(''); setPasswordError('');
        if (next !== confirmation) { setPasswordError('The new passwords do not match.'); return; }
        if (current === next) { setPasswordError('Choose a password different from your current password.'); return; }
        // Passwords are never put in the shared store, local/session storage or logs.
        // Clear the visible inputs before the network request, including on failure.
        element.reset();
        inFlight.current = true; setBusy('password');
        try { await changeMyPassword(current, next); }
        catch (error) { if (mounted.current) setPasswordError(errorText(error)); }
        finally { inFlight.current = false; if (mounted.current) setBusy(null); }
    }
    if (loading) return <p role="status" className="text-fg-dim">Loading your profile…</p>;
    if (loadError) return <div role="alert" className="space-y-3 text-danger"><p>{loadError}</p><Button onClick={() => setReload(value => value + 1)}>Retry</Button></div>;
    if (!profile) return null;
    return <div className="enter space-y-5 max-w-3xl">
        {notice && <p role="status" className="text-signal border border-signal/40 p-3">{notice}</p>}
        <Panel title="Account">
            <div className="px-5 py-3 grid sm:grid-cols-2 gap-x-6">
                <KeyVal k="User ID" v={profile.userId} /><KeyVal k="Email" v={profile.email} />
                <KeyVal k="Role" v={profile.isRootAdmin ? 'Root Admin' : profile.role} /><KeyVal k="Status" v={profile.status} />
            </div>
            <p className="px-5 pb-4 text-xs text-fg-dim">Email, role and account status cannot be changed here.</p>
        </Panel>
        <Panel title="Your Name">
            <form className="p-5 space-y-4" onSubmit={saveNames}>
                <fieldset disabled={Boolean(busy)} className="space-y-4">
                    <div className="grid sm:grid-cols-2 gap-4">
                        <Field label="First name"><Input autoComplete="given-name" required maxLength={100} value={form.firstName} onChange={event => setForm(previous => ({ ...previous, firstName: event.target.value }))} /></Field>
                        <Field label="Last name"><Input autoComplete="family-name" required maxLength={100} value={form.lastName} onChange={event => setForm(previous => ({ ...previous, lastName: event.target.value }))} /></Field>
                    </div>
                    {nameError && <p role="alert" className="text-sm text-danger">{nameError}</p>}
                    <Button type="submit" variant="primary">{busy === 'names' ? 'Saving…' : 'Save name'}</Button>
                </fieldset>
            </form>
        </Panel>
        <Panel title="Change Password">
            <form className="p-5 space-y-4" onSubmit={savePassword}>
                <p className="text-sm text-fg-dim">Use at least 12 characters with uppercase and lowercase letters, a number and a symbol. You’ll need to sign in again after changing your password.</p>
                <fieldset disabled={Boolean(busy)} className="space-y-4">
                    <Field label="Current password"><Input name="currentPassword" type="password" autoComplete="current-password" required maxLength={256} /></Field>
                    <Field label="New password"><Input name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={256} /></Field>
                    <Field label="Confirm new password"><Input name="confirmPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={256} /></Field>
                    {passwordError && <p role="alert" className="text-sm text-danger">{passwordError}</p>}
                    <Button type="submit" variant="primary">{busy === 'password' ? 'Changing password…' : 'Change password'}</Button>
                </fieldset>
                <p className="text-xs text-fg-dim">Forgot your current password? Sign out, open the Cognito sign-in page and choose “Forgot your password?”.</p>
            </form>
        </Panel>
    </div>;
}
