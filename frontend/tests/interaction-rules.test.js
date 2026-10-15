import test from 'node:test';
import assert from 'node:assert/strict';
import { needsFollowUpTask, nextComplaintStatus, shouldCascadeTask } from '../src/interaction-rules.js';

test('follow-up tasks are created only for Follow-up Required or Complaint interactions', () => {
    assert.equal(needsFollowUpTask({ type: 'Call', outcome: 'Follow-up Required' }), true);
    assert.equal(needsFollowUpTask({ type: 'Complaint', outcome: 'Resolved' }), true);
    assert.equal(needsFollowUpTask({ type: 'Call', outcome: 'Escalated' }), false);
    assert.equal(needsFollowUpTask({ type: 'Meeting', outcome: 'Resolved' }), false);
});

test('complaint lifecycle advances one valid stage and closes permanently', () => {
    assert.equal(nextComplaintStatus('Open'), 'Investigating');
    assert.equal(nextComplaintStatus('Investigating'), 'Resolved');
    assert.equal(nextComplaintStatus('Resolved'), 'Closed');
    assert.equal(nextComplaintStatus('Closed'), null);
    assert.equal(nextComplaintStatus('Invalid'), null);
});

test('task completion cascades only to non-Complaint interactions', () => {
    const task = { interactionId: 'int-1' };
    assert.equal(shouldCascadeTask(task, { id: 'int-1', type: 'Call' }), true);
    assert.equal(shouldCascadeTask(task, { id: 'int-1', type: 'Complaint' }), false);
    assert.equal(shouldCascadeTask({ interactionId: null }, { id: 'int-1', type: 'Call' }), false);
});
