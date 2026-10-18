const test = require('node:test');
const assert = require('node:assert/strict');
const { COMPLAINT_STATUSES, nextComplaintStatus, validateGoal, validateInteraction, validateTask } = require('../src/validation');
const { initialGoalAmount, interactionTaskNotes, shouldResolveOnTaskCompletion } = require('../src/app');

test('goal validation accepts the feature contract and rejects invalid fields', () => {
  assert.deepEqual(validateGoal({ goalType: 'Retirement', goalName: 'Retirement fund', targetAmount: '100000.00', targetDate: '2035-12-31' }), []);
  assert.equal(validateGoal({ goalType: 'Other', goalName: '', targetAmount: '0', targetDate: 'bad' }).length, 3);
});

test('goal creation preserves supplied current amount and defaults an omitted amount to zero', () => {
  assert.equal(initialGoalAmount({ currentAmount: '101.00' }), '101.00');
  assert.equal(initialGoalAmount({}), '0.00');
  assert.equal(validateGoal({ goalType: 'Property', goalName: 'House', targetAmount: '100000.00', targetDate: '2030-01-01', currentAmount: 'not-a-number' }).length, 1);
});

test('interaction validation accepts complaint fields', () => {
  assert.deepEqual(validateInteraction({ type: 'Complaint', channel: 'Email', notes: 'Fee dispute', outcome: 'Follow-up Required' }), []);
  assert.equal(validateInteraction({ type: 'Call', channel: 'Phone', notes: 4, outcome: 'Resolved' }).length, 1);
});

test('complaint transitions are forward-only and Closed is terminal', () => {
  assert.deepEqual(COMPLAINT_STATUSES, ['Open', 'Investigating', 'Resolved', 'Closed']);
  assert.equal(nextComplaintStatus('Open'), 'Investigating');
  assert.equal(nextComplaintStatus('Investigating'), 'Resolved');
  assert.equal(nextComplaintStatus('Resolved'), 'Closed');
  assert.equal(nextComplaintStatus('Closed'), null);
});

test('system task validation requires the assigned agent and due date', () => {
  assert.equal(validateTask({ clientId: 'client', assignedAgentId: 'agent', dueDate: '2030-01-01', priority: 'High' }).length, 0);
  assert.equal(validateTask({ clientId: 'client', priority: 'High' }).length, 2);
});

test('interaction follow-up task notes identify their source interaction', () => {
  assert.equal(interactionTaskNotes({ interaction_id: 'interaction-1', type: 'Complaint', notes: '  Fee   dispute  ' }), 'Complaint · interaction-1 — Fee dispute');
});

test('completing a complaint task resolves its interaction outcome but leaves complaint stage separate', () => {
  assert.equal(shouldResolveOnTaskCompletion({ type: 'Complaint', outcome: 'Follow-up Required', complaint_status: 'Investigating' }), true);
  assert.equal(shouldResolveOnTaskCompletion({ type: 'Call', outcome: 'Resolved' }), false);
  assert.equal(shouldResolveOnTaskCompletion(null), false);
});
