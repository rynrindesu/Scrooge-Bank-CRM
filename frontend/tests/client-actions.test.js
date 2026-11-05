import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REASON_MAX, canCloseAccount, canManageClient, canReactivateClient, canViewAllClients, matchingAgents, reasonFailure, reasonReady } from '../src/client-actions.js';

const agent = { id: 'a', role: 'agent' };

test('the agent filter lists every status unless narrowed by status or name', () => {
    const pending = { firstName: 'Pia', lastName: 'Tan', status: 'PendingRegistration' };
    const active = { firstName: 'Alex', lastName: 'Tan', status: 'Active' };
    const disabled = { firstName: 'Dana', lastName: 'Lim', status: 'Disabled' };
    const agents = [pending, active, disabled];
    assert.deepEqual(matchingAgents(agents, '', ''), agents);
    assert.deepEqual(matchingAgents(agents, '', 'PendingRegistration'), [pending]);
    assert.deepEqual(matchingAgents(agents, '', 'Disabled'), [disabled]);
    assert.deepEqual(matchingAgents(agents, ' TAN ', ''), [pending, active]);
    assert.deepEqual(matchingAgents(agents, 'tan', 'Active'), [active]);
    assert.deepEqual(matchingAgents(agents, 'lim', 'Active'), []);
});

test('Edit and Deactivate are shown only to Agents on Active clients', () => {
    assert.equal(canManageClient(agent, { status: 'Active' }), true);
    assert.equal(canManageClient(agent, { status: 'Deactivated' }), false);
    assert.equal(canManageClient({ role: 'admin' }, { status: 'Active' }), false);
    assert.equal(canManageClient({ role: 'root_admin' }, { status: 'Active' }), false);
    assert.equal(canManageClient(agent, null), false);
});

test('confirm stays disabled until a non-blank reason within 500 characters is entered', () => {
    assert.equal(REASON_MAX, 500);
    for (const reason of ['', '   ', undefined, 'x'.repeat(501)]) assert.equal(reasonReady(reason), false, String(reason));
    for (const reason of ['x', '  Moved overseas  ', 'x'.repeat(500)]) assert.equal(reasonReady(reason), true);
});

test('reason dialog failures show the API message, the reason issue, or the unavailable text', () => {
    assert.equal(reasonFailure({ status: 409, code: 'INVALID_STATE', message: 'This client is already deactivated.' }), 'This client is already deactivated.');
    assert.equal(reasonFailure({ status: 400, message: 'Check the highlighted fields.', details: [{ field: 'reason', issue: 'A reason is required.' }] }), 'A reason is required.');
    assert.equal(reasonFailure({ status: 400, message: 'Check the highlighted fields.', details: [] }), 'Check the highlighted fields.');
    assert.equal(reasonFailure({ status: 503 }, { unavailable: 'Try later.' }), 'Try later.');
    assert.equal(reasonFailure({ status: 404 }, { notFound: 'Account gone.' }), 'Account gone.');
    assert.equal(reasonFailure({ status: 404 }), 'This client is no longer assigned to you.');
    assert.match(reasonFailure(new Error('network')), /could not be confirmed/);
    // Another field's issue (the chosen agent) is shown when the reason itself is fine.
    assert.equal(reasonFailure({ status: 400, message: 'Check the highlighted fields.', details: [{ field: 'assignedAgentId', issue: 'Choose an active Agent.' }] }), 'Choose an active Agent.');
    assert.equal(reasonFailure({ status: 403 }), 'Only the assigned Agent can do this.');
    assert.equal(reasonFailure({ status: 403 }, { forbidden: 'Only an Admin can reactivate a client.' }), 'Only an Admin can reactivate a client.');
});

test('Reactivate is shown only to Admins and Root Admin on Deactivated clients', () => {
    for (const role of ['admin', 'root_admin']) {
        assert.equal(canReactivateClient({ role }, { status: 'Deactivated' }), true);
        assert.equal(canReactivateClient({ role }, { status: 'Active' }), false);
    }
    assert.equal(canReactivateClient(agent, { status: 'Deactivated' }), false);
    assert.equal(canReactivateClient({ role: 'admin' }, null), false);
});

test('Close account is shown only to Agents on Active accounts', () => {
    assert.equal(canCloseAccount(agent, { status: 'Active' }), true);
    assert.equal(canCloseAccount(agent, { status: 'Closed' }), false);
    assert.equal(canCloseAccount({ role: 'admin' }, { status: 'Active' }), false);
});

test('the All clients view is for Admins and Root Admin; their profile view has no Agent actions', () => {
    for (const role of ['admin', 'root_admin']) {
        assert.equal(canViewAllClients({ role }), true);
        assert.equal(canManageClient({ role }, { status: 'Active' }), false);
        assert.equal(canCloseAccount({ role }, { status: 'Active' }), false);
    }
    assert.equal(canViewAllClients(agent), false);
    assert.equal(canViewAllClients(null), false);
});
