import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadAccountCreation, prepareAccountCreation, clearAccountCreation } from '../src/api/account-creation.js';
let stored;
beforeEach(() => {
    stored = new Map();
    globalThis.sessionStorage = {
        getItem: key => stored.get(key) || null,
        setItem: (key, value) => stored.set(key, value),
        removeItem: key => stored.delete(key)
    };
});
const input = { type: 'Savings', currency: 'SGD', branchId: ' br-012 ', initialDeposit: '1,500' };
test('reload restores exact normalized account request and key, isolated by Agent and client', () => {
    const draft = prepareAccountCreation('agent-a', 'client-a', input);
    assert.equal(draft.input.branchId, 'BR-012');
    assert.equal(draft.input.initialDeposit, '1500.00');
    assert.deepEqual(loadAccountCreation('agent-a', 'client-a'), draft);
    assert.deepEqual(prepareAccountCreation('agent-a', 'client-a', input), draft);
    assert.notEqual(prepareAccountCreation('agent-b', 'client-a', input).key, draft.key);
    assert.notEqual(prepareAccountCreation('agent-a', 'client-b', input).key, draft.key);
    assert.throws(() => prepareAccountCreation('agent-a', 'client-a', { ...input, type: 'Business' }), /Retry the saved/);
    clearAccountCreation('agent-a', 'client-a', 'wrong-key');
    assert.deepEqual(loadAccountCreation('agent-a', 'client-a'), draft);
    clearAccountCreation('agent-a', 'client-a', draft.key);
    assert.equal(loadAccountCreation('agent-a', 'client-a'), null);
});
test('unavailable or corrupted storage cannot silently start a new account submission', () => {
    sessionStorage.setItem = () => { throw new Error('Storage blocked'); };
    assert.throws(() => prepareAccountCreation('a', 'c', input), /Storage blocked/);
    sessionStorage.getItem = () => JSON.stringify({ key: 'invalid', input });
    assert.throws(() => prepareAccountCreation('a', 'c', input), /cannot be read/);
});
test('a draft needs a valid initial deposit, and a saved draft without one cannot be read', () => {
    assert.throws(() => prepareAccountCreation('a', 'c', { ...input, initialDeposit: '-5' }), /0.00 or more/);
    sessionStorage.setItem('crm.account-creation.a.c', JSON.stringify({ key: crypto.randomUUID(), input: { type: 'Savings', currency: 'SGD', branchId: 'BR-1' } }));
    assert.throws(() => loadAccountCreation('a', 'c'), /cannot be read/);
});
