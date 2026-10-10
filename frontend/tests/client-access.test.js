import test from 'node:test';
import assert from 'node:assert/strict';
import { canViewClient, scopeClientState, canManageUser } from '../src/client-access.js';
const a = { id: 'agent-a', role: 'agent' };
const own = { id: 'own', createdBy: 'agent-a', agentId: 'agent-b' };
const other = { id: 'other', createdBy: 'agent-b', agentId: 'agent-a' };
test('client visibility follows original creator even after reassignment', () => {
    assert.equal(canViewClient(a, own), true);
    assert.equal(canViewClient(a, other), false);
    assert.equal(canViewClient(a, { id: 'legacy', agentId: a.id }), false);
    assert.equal(canViewClient(null, own), false);
    assert.equal(canViewClient({ role: 'admin' }, other), true);
    assert.equal(canViewClient({ role: 'root_admin' }, other), true);
});
test('all client-related views receive only records for clients created by this Agent', () => {
    const related = [{ clientId: 'own' }, { clientId: 'other' }];
    const state = { clients: [own, other], accounts: [{ id: 'a1', clientId: 'own' }, { id: 'a2', clientId: 'other' }],
        transactions: [{ accountId: 'a1' }, { accountId: 'a2' }], interactions: related, tasks: related,
        goals: related, docs: related, risk: related, insights: related,
        riskRecalcs: { own: {}, other: {} }, insightsGenerating: { own: true, other: true },
        onboardingJobs: [{ createdBy: a.id }, { createdBy: 'agent-b' }, { createdBy: a.id, clientId: 'other' }],
        audit: [{ detail: 'other client details' }], ingestionBatches: [{}], riskJob: { clientIds: ['other'] } };
    const visible = scopeClientState(state, a);
    assert.deepEqual(visible.clients, [own]);
    assert.deepEqual(visible.transactions, [{ accountId: 'a1' }]);
    for (const key of ['interactions', 'tasks', 'goals', 'docs', 'risk', 'insights']) assert.deepEqual(visible[key], [{ clientId: 'own' }]);
    assert.deepEqual(Object.keys(visible.riskRecalcs), ['own']);
    assert.deepEqual(Object.keys(visible.insightsGenerating), ['own']);
    assert.deepEqual(visible.onboardingJobs, [{ createdBy: a.id }]);
    assert.deepEqual(visible.audit, []);
    assert.deepEqual(visible.ingestionBatches, []);
    assert.equal(visible.riskJob, null);
    assert.equal(state.clients.length, 2);
    assert.equal(scopeClientState(state, { role: 'admin' }), state);
});
test('viewing another manager’s Agent does not expose edit controls', () => {
    const admin = { id: 'admin-a', role: 'admin' };
    assert.equal(canManageUser(admin, { role: 'Agent', createdBy: 'admin-a' }), true);
    assert.equal(canManageUser(admin, { role: 'Agent', createdBy: 'admin-b' }), false);
    assert.equal(canManageUser({ role: 'root_admin' }, { role: 'Agent' }), false);
    assert.equal(canManageUser({ role: 'root_admin' }, { role: 'Admin', isRootAdmin: false }), true);
});
