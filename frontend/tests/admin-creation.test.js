import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCreation, saveCreation, clearCreation, advanceCreation, canCorrectCreation } from '../src/api/admin-creation.js';

const draft = { key: 'same-submission-key', input: { firstName: 'Test', lastName: 'Admin', email: 'admin@example.com', role: 'Admin' } };
const user = { userId: 'real-id', ...draft.input };
const memory = () => {
    const values = new Map();
    return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};
test('lost create response can resume after reload with the exact same body and key', async () => {
    const storage = memory(), calls = [];
    saveCreation(storage, 'root', draft);
    const api = { createUser: async (input, key) => { calls.push({ input, key }); if (calls.length === 1) throw new TypeError('connection lost'); return user; } };
    await assert.rejects(advanceCreation(api, draft));
    assert.equal(loadCreation(storage, 'another-root'), null);
    const restored = loadCreation(storage, 'root');
    assert.deepEqual(await advanceCreation(api, restored), { user });
    assert.deepEqual(calls[0], calls[1]);
    clearCreation(storage, 'root');
    assert.equal(loadCreation(storage, 'root'), null);
});
test('202 is pending, survives reload, and polling never submits another invitation', async () => {
    const storage = memory(); let creates = 0, checks = 0;
    const api = {
        createUser: async () => { creates++; return { status: 'Pending', jobId: 'job-1' }; },
        operation: async id => { assert.equal(id, 'job-1'); checks++; return checks === 1 ? { status: 'Pending', jobId: id } : { status: 'Complete', user }; }
    };
    const first = await advanceCreation(api, draft);
    assert.equal(first.user, undefined);
    saveCreation(storage, 'root', first.draft);
    const second = await advanceCreation(api, loadCreation(storage, 'root'));
    assert.equal(second.user, undefined);
    assert.deepEqual(await advanceCreation(api, second.draft), { user });
    assert.equal(creates, 1);
});
test('unconfirmed or malformed responses never become a successful account', async () => {
    for (const response of [{}, { status: 'Complete' }, { status: 'Pending' }]) {
        await assert.rejects(advanceCreation({ createUser: async () => response }, draft), /could not be confirmed/);
    }
});
test('only definitive rejection allows edits; unknown outcomes preserve the request', () => {
    for (const code of ['VALIDATION_FAILED', 'DUPLICATE']) assert.equal(canCorrectCreation({ code }, draft), true);
    for (const code of [undefined, 'INTERNAL_ERROR', 'DEPENDENCY_UNAVAILABLE', 'UNAUTHENTICATED', 'IDEMPOTENCY_CONFLICT']) assert.equal(canCorrectCreation({ code }, draft), false);
    assert.equal(canCorrectCreation({ code: 'DUPLICATE' }, { ...draft, jobId: 'job-1' }), false);
});

test('Agent invitations retain their role and stay isolated by manager and account type', async () => {
    const storage = memory();
    const agentDraft = { key: 'agent-key', input: { ...draft.input, email: 'agent@example.com', role: 'Agent' } };
    saveCreation(storage, 'admin-a', agentDraft);
    saveCreation(storage, 'admin-a', draft);
    assert.deepEqual(loadCreation(storage, 'admin-a', 'Agent'), agentDraft);
    assert.deepEqual(loadCreation(storage, 'admin-a', 'Admin'), draft);
    assert.equal(loadCreation(storage, 'admin-b', 'Agent'), null);
    const api = { createUser: async (input, key) => {
        assert.equal(input.role, 'Agent'); assert.equal(key, 'agent-key');
        return { userId: 'agent-id', ...input };
    } };
    assert.equal((await advanceCreation(api, loadCreation(storage, 'admin-a', 'Agent'))).user.role, 'Agent');
    clearCreation(storage, 'admin-a', 'Agent');
    assert.equal(loadCreation(storage, 'admin-a', 'Agent'), null);
    assert.deepEqual(loadCreation(storage, 'admin-a', 'Admin'), draft);
});
