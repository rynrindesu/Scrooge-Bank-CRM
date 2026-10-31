const test = require('node:test');
const assert = require('node:assert/strict');
const { COMPLAINT_STATUSES, nextComplaintStatus, resumeInvestigationStatus, validateGoal, validateInteraction, validateTask } = require('../src/validation');
const { initialGoalAmount, interactionTaskNotes, interactionTaskPriority, isFollowUpRequired, shouldResolveOnTaskCompletion } = require('../src/app');

test('goal validation accepts the feature contract and rejects invalid fields', () => {
  assert.deepEqual(validateGoal({ goalType: 'Retirement', goalName: 'Retirement fund', targetAmount: '100000.00', targetDate: '2035-12-31' }), []);
  assert.equal(validateGoal({ goalType: 'Other', goalName: '', targetAmount: '0', targetDate: 'bad' }).length, 3);
});

test('goal creation preserves supplied current amount and defaults an omitted amount to zero', () => {
  assert.equal(initialGoalAmount({ currentAmount: '101.00' }), '101.00');
  assert.equal(initialGoalAmount({}), '0.00');
  assert.equal(validateGoal({ goalType: 'Property', goalName: 'House', targetAmount: '100000.00', targetDate: '2030-01-01', currentAmount: 'not-a-number' }).length, 1);
});

test('interaction validation accepts the purpose and channel contract', () => {
  assert.deepEqual(validateInteraction({ type: 'Complaint', channel: 'Email', notes: 'Fee dispute', outcome: 'Follow-up Required', followUpDueDate: '2030-01-03' }), []);
  assert.deepEqual(validateInteraction({ type: 'Financial Planning/Product Review', channel: 'Video Call', notes: 'Portfolio review', outcome: 'Resolved' }), []);
  assert.equal(validateInteraction({ type: 'General Enquiry', channel: 'Chat', notes: 'Unsupported channel', outcome: 'Resolved' }).length, 1);
  assert.equal(validateInteraction({ type: 'Call', channel: 'Phone', notes: 'Legacy type', outcome: 'Resolved' }).length, 1);
  assert.equal(validateInteraction({ type: 'General Enquiry', channel: 'In-Person', notes: 4, outcome: 'Resolved' }).length, 1);
  assert.equal(validateInteraction({ type: 'Complaint', channel: 'Email', notes: 'Fee dispute', outcome: 'Escalated' }).some(issue => issue.field === 'followUpDueDate'), true);
  assert.equal(validateInteraction({ type: 'General Enquiry', channel: 'Phone', notes: 'Call back', outcome: 'Follow-up Required', followUpDueDate: '2030-02-30' }).some(issue => issue.field === 'followUpDueDate'), true);
});

test('resolved complaints do not create follow-up tasks', () => {
  assert.equal(isFollowUpRequired({ type: 'Complaint', outcome: 'Resolved' }), false);
  assert.equal(isFollowUpRequired({ type: 'Complaint', outcome: 'Escalated' }), true);
  assert.equal(isFollowUpRequired({ type: 'Complaint', outcome: 'Follow-up Required' }), true);
  assert.equal(isFollowUpRequired({ type: 'General Enquiry', outcome: 'Resolved' }), false);
});

test('complaint transitions are forward-only and Closed is terminal', () => {
  assert.deepEqual(COMPLAINT_STATUSES, ['Open', 'Investigating', 'Resolved', 'Closed']);
  assert.equal(nextComplaintStatus('Open'), 'Investigating');
  assert.equal(nextComplaintStatus('Investigating'), 'Resolved');
  assert.equal(nextComplaintStatus('Resolved'), 'Closed');
  assert.equal(nextComplaintStatus('Closed'), null);
});

test('only a resolved complaint can resume investigation', () => {
  assert.equal(resumeInvestigationStatus('Resolved'), 'Investigating');
  assert.equal(resumeInvestigationStatus('Closed'), null);
  assert.equal(resumeInvestigationStatus('Investigating'), null);
});

test('system task validation requires the assigned agent and due date', () => {
  assert.equal(validateTask({ clientId: 'client', assignedAgentId: 'agent', dueDate: '2030-01-01', priority: 'High' }).length, 0);
  assert.equal(validateTask({ clientId: 'client', priority: 'High' }).length, 2);
  assert.equal(validateTask({ clientId: 'client', assignedAgentId: 'agent', dueDate: '2030-02-30', priority: 'High' }).some(issue => issue.field === 'dueDate'), true);
  assert.equal(validateTask({ clientId: 'client', assignedAgentId: 'agent', dueDate: '2030-13-01', priority: 'High' }).some(issue => issue.field === 'dueDate'), true);
});

test('interaction follow-up task notes contain only the description', () => {
  assert.equal(interactionTaskNotes({ interaction_id: 'interaction-1', type: 'Complaint', notes: '  Fee   dispute  ' }), 'Fee dispute');
});

test('complaint follow-up tasks always use High priority', () => {
  assert.equal(interactionTaskPriority({ type: 'Complaint', followUpPriority: 'Low' }), 'High');
  assert.equal(interactionTaskPriority({ type: 'General Enquiry', followUpPriority: 'High' }), 'High');
  assert.equal(interactionTaskPriority({ type: 'General Enquiry' }), 'Med');
  assert.equal(validateInteraction({ type: 'General Enquiry', channel: 'Phone', notes: 'Call back', outcome: 'Follow-up Required', followUpPriority: 'Urgent' }).some(issue => issue.field === 'followUpPriority'), true);
});

test('task completion cascades to unresolved linked interactions, including complaint closure', () => {
  assert.equal(shouldResolveOnTaskCompletion({ type: 'Complaint', outcome: 'Follow-up Required', complaint_status: 'Investigating' }), true);
  assert.equal(shouldResolveOnTaskCompletion({ type: 'Complaint', outcome: 'Resolved', complaint_status: 'Closed' }), false);
  assert.equal(shouldResolveOnTaskCompletion({ type: 'Call', outcome: 'Resolved' }), false);
  assert.equal(shouldResolveOnTaskCompletion(null), false);
});
