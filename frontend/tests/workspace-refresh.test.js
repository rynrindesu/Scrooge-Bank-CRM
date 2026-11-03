import test from 'node:test';
import assert from 'node:assert/strict';
import { REFRESH_AFTER, bumpRevisions, initialRevisions } from '../src/workspace-refresh.js';

test('every list starts at zero', () => {
    assert.deepEqual(initialRevisions(), { goals: 0, interactions: 0, tasks: 0 });
});

test('a Retry bumps only its own list', () => {
    for (const resource of ['goals', 'interactions', 'tasks']) {
        const next = bumpRevisions(initialRevisions(), [resource]);
        for (const other of Object.keys(next)) assert.equal(next[other], other === resource ? 1 : 0, `${resource} retry changed ${other}`);
    }
});

test('bumping does not change the object it was given', () => {
    const before = initialRevisions();
    bumpRevisions(before, ['goals', 'tasks']);
    assert.deepEqual(before, initialRevisions());
});

test('bumping several lists, or the same list again, adds up', () => {
    const once = bumpRevisions(initialRevisions(), ['goals', 'interactions']);
    assert.deepEqual(once, { goals: 1, interactions: 1, tasks: 0 });
    assert.deepEqual(bumpRevisions(once, ['interactions']), { goals: 1, interactions: 2, tasks: 0 });
});

test('saving a task reloads only tasks', () => {
    assert.deepEqual(bumpRevisions(initialRevisions(), REFRESH_AFTER.task), { goals: 0, interactions: 0, tasks: 1 });
});

test('saving a goal reloads goals and interactions, not tasks', () => {
    assert.deepEqual(bumpRevisions(initialRevisions(), REFRESH_AFTER.goal), { goals: 1, interactions: 1, tasks: 0 });
});

test('saving an interaction reloads goals, interactions and tasks', () => {
    assert.deepEqual(bumpRevisions(initialRevisions(), REFRESH_AFTER.interaction), { goals: 1, interactions: 1, tasks: 1 });
});

test('a task or complaint status change reloads interactions and tasks, not goals', () => {
    for (const change of ['taskStatus', 'complaintStatus']) {
        assert.deepEqual(bumpRevisions(initialRevisions(), REFRESH_AFTER[change]), { goals: 0, interactions: 1, tasks: 1 }, change);
    }
});

test('no change reloads anything else, such as accounts', () => {
    const lists = new Set(Object.keys(initialRevisions()));
    for (const resources of Object.values(REFRESH_AFTER)) {
        for (const resource of resources) assert.ok(lists.has(resource), resource);
    }
});
