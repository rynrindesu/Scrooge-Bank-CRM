import test from 'node:test';
import assert from 'node:assert/strict';
import { followUpTaskTitle, needsFollowUpTask, nextComplaintStatus, shouldResolveLinkedInteraction } from '../src/interaction-rules.js';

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

test('task completion resolves the linked interaction outcome for complaints and non-complaints', () => {
    const task = { interactionId: 'int-1' };
    assert.equal(shouldResolveLinkedInteraction(task, { id: 'int-1', type: 'Call' }), true);
    assert.equal(shouldResolveLinkedInteraction(task, { id: 'int-1', type: 'Complaint', complaintStatus: 'Investigating' }), true);
    assert.equal(shouldResolveLinkedInteraction({ interactionId: null }, { id: 'int-1', type: 'Call' }), false);
});

test('follow-up task label identifies the source interaction', () => {
    assert.equal(followUpTaskTitle({ type: 'Complaint', id: 'INT-1', notes: 'Fee dispute' }), 'Complaint · INT-1 — Fee dispute');
    assert.equal(followUpTaskTitle({ type: 'Call', id: 'INT-2', notes: '  Asked about  renewal  ' }), 'Call · INT-2 — Asked about renewal');
});
