import test from 'node:test';
import assert from 'node:assert/strict';
import { canCompleteTask, completeLinkedTasksOnComplaintClose, followUpTaskTitle, isComplaintTask, needsFollowUpTask, nextComplaintStatus, resumeInvestigationStatus, shouldResolveLinkedInteraction, taskDisplayTitle } from '../src/interaction-rules.js';
import { normalizeLegacyInteraction } from '../src/interaction-rules.js';

test('follow-up tasks are created for required follow-ups and unresolved complaints', () => {
    assert.equal(needsFollowUpTask({ type: 'General Enquiry', outcome: 'Follow-up Required' }), true);
    assert.equal(needsFollowUpTask({ type: 'Complaint', outcome: 'Follow-up Required' }), true);
    assert.equal(needsFollowUpTask({ type: 'Complaint', outcome: 'Escalated' }), true);
    assert.equal(needsFollowUpTask({ type: 'Complaint', outcome: 'Resolved' }), false);
    assert.equal(needsFollowUpTask({ type: 'General Enquiry', outcome: 'Escalated' }), false);
});

test('legacy contact types move to General Enquiry and preserve their channel', () => {
    assert.deepEqual(normalizeLegacyInteraction({ id: 'int-call', type: 'Call', channel: 'Phone' }), { id: 'int-call', type: 'General Enquiry', channel: 'Phone' });
    assert.deepEqual(normalizeLegacyInteraction({ id: 'int-meeting', type: 'Meeting', channel: 'In-Person' }), { id: 'int-meeting', type: 'General Enquiry', channel: 'In-Person' });
    assert.deepEqual(normalizeLegacyInteraction({ id: 'int-email', type: 'Email', channel: 'Email' }), { id: 'int-email', type: 'General Enquiry', channel: 'Email' });
    assert.deepEqual(normalizeLegacyInteraction({ id: 'int-chat', type: 'General Enquiry', channel: 'Chat' }), { id: 'int-chat', type: 'General Enquiry', channel: 'Video Call' });
    assert.deepEqual(normalizeLegacyInteraction({ id: 'int-video', type: 'General Enquiry', channel: 'Video' }), { id: 'int-video', type: 'General Enquiry', channel: 'Video Call' });
});

test('complaint lifecycle advances one valid stage and closes permanently', () => {
    assert.equal(nextComplaintStatus('Open'), 'Investigating');
    assert.equal(nextComplaintStatus('Investigating'), 'Resolved');
    assert.equal(nextComplaintStatus('Resolved'), 'Closed');
    assert.equal(nextComplaintStatus('Closed'), null);
    assert.equal(nextComplaintStatus('Invalid'), null);
});

test('only a resolved complaint can resume investigation', () => {
    assert.equal(resumeInvestigationStatus('Resolved'), 'Investigating');
    assert.equal(resumeInvestigationStatus('Closed'), null);
    assert.equal(resumeInvestigationStatus('Investigating'), null);
});

test('closing a complaint completes its linked open task only', () => {
    const tasks = [
        { id: 'task-open', interactionId: 'int-1', status: 'In-Progress' },
        { id: 'task-done', interactionId: 'int-1', status: 'Done' },
        { id: 'task-other', interactionId: 'int-2', status: 'Open' },
    ];
    const completedAt = '2026-10-18T12:00:00.000Z';
    const result = completeLinkedTasksOnComplaintClose(tasks, 'int-1', 'Closed', completedAt);
    assert.deepEqual(result.completedTaskIds, ['task-open']);
    assert.deepEqual(result.tasks, [
        { ...tasks[0], status: 'Done', completedAt },
        tasks[1],
        tasks[2],
    ]);
    assert.deepEqual(completeLinkedTasksOnComplaintClose(tasks, 'int-1', 'Resolved', completedAt), { tasks, completedTaskIds: [] });
});

test('task completion resolves the linked interaction outcome for complaints and non-complaints', () => {
    const task = { interactionId: 'int-1' };
    assert.equal(shouldResolveLinkedInteraction(task, { id: 'int-1', type: 'General Enquiry' }), true);
    assert.equal(shouldResolveLinkedInteraction(task, { id: 'int-1', type: 'Complaint', complaintStatus: 'Investigating' }), true);
    assert.equal(shouldResolveLinkedInteraction({ interactionId: null }, { id: 'int-1', type: 'General Enquiry' }), false);
});

test('follow-up task label identifies the source interaction', () => {
    assert.equal(followUpTaskTitle({ type: 'Complaint', id: 'INT-1', notes: 'Fee dispute' }), 'Complaint · INT-1: Fee dispute');
    assert.equal(followUpTaskTitle({ type: 'General Enquiry', id: 'INT-2', notes: '  Asked about  renewal  ' }), 'General Enquiry · INT-2: Asked about renewal');
});

test('task display titles identify complaint and required follow-up tasks consistently', () => {
    assert.equal(taskDisplayTitle({ interactionType: 'Complaint', notes: 'can u check this' }), 'Complaint: can u check this');
    assert.equal(taskDisplayTitle({ interactionType: 'General Enquiry', interactionOutcome: 'Follow-up Required', notes: 'get back to client' }), 'Follow-up required: get back to client');
    assert.equal(taskDisplayTitle({ interactionType: 'General Enquiry', interactionOutcome: 'Resolved', notes: 'review account' }), 'review account');
});

test('complaint-linked tasks use complaint lifecycle instead of direct completion', () => {
    const complaintTask = { interactionId: 'int-1', interactionType: 'Complaint' };
    const regularTask = { interactionId: 'int-2', interactionType: 'General Enquiry' };

    assert.equal(isComplaintTask(complaintTask), true);
    assert.equal(canCompleteTask(complaintTask), false);
    assert.equal(isComplaintTask(regularTask), false);
    assert.equal(canCompleteTask(regularTask), true);
});
