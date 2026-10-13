import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { prepareCreation, pendingCreation, clearCreation } from '../src/api/client-creation.js';

let stored;
beforeEach(() => {
    stored = new Map();
    globalThis.sessionStorage = {
        getItem: key => stored.get(key) || null,
        setItem: (key, value) => stored.set(key, value),
        removeItem: key => stored.delete(key)
    };
});
const input = { fullName: 'Example Sensitive Name', email: 'example@example.test', reviewed: true };
const file = new File(['sample document bytes'], 'personal-name.png');

test('reload/retry preserves key without storing form values or document bytes', async () => {
    const key = await prepareCreation('agent-a', input, file);
    assert.equal(await prepareCreation('agent-a', { reviewed: true, email: input.email, fullName: input.fullName }, file), key);
    assert.equal(pendingCreation('agent-a').key, key);
    const saved = [...stored.values()].join('');
    assert.equal(saved.includes(input.fullName), false);
    assert.equal(saved.includes(input.email), false);
    assert.equal(saved.includes(file.name), false);
    assert.equal(saved.includes('sample document bytes'), false);
});

test('uncertain outcomes prevent changing payload/file under a new key; agents remain isolated', async () => {
    const key = await prepareCreation('agent-a', input, file);
    await assert.rejects(prepareCreation('agent-a', { ...input, fullName: 'Other' }, file), /unresolved/);
    await assert.rejects(prepareCreation('agent-a', input, new File(['different bytes'], 'same.png')), /unresolved/);
    assert.notEqual(await prepareCreation('agent-b', input, file), key);
    clearCreation('agent-a', 'wrong-key');
    assert.equal(pendingCreation('agent-a').key, key);
    clearCreation('agent-a', key);
    assert.equal(pendingCreation('agent-a'), null);
});

test('blocked session storage fails before a submission can be prepared', async () => {
    globalThis.sessionStorage.setItem = () => { throw new Error('Storage unavailable'); };
    await assert.rejects(prepareCreation('agent-a', input, file), /Storage unavailable/);
});


test('creation without a file preserves its retry key and rejects changing attachment state', async () => {
    const key = await prepareCreation('agent-a', input, null);
    assert.equal(await prepareCreation('agent-a', input, null), key);
    await assert.rejects(prepareCreation('agent-a', input, file), /unresolved/);
    clearCreation('agent-a', key);
    const attachedKey = await prepareCreation('agent-a', input, file);
    await assert.rejects(prepareCreation('agent-a', input, null), /unresolved/);
    assert.equal(pendingCreation('agent-a').key, attachedKey);
});
