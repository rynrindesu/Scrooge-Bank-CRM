const GOAL_TYPES = new Set(['Property', 'Retirement', 'Education', 'Other']);
const GOAL_STATUSES = new Set(['Active', 'Completed', 'Cancelled']);
const INTERACTION_TYPES = new Set(['Complaint', 'Goal Discussion', 'Account Servicing', 'Financial Planning/Product Review', 'General Enquiry']);
const CHANNELS = new Set(['Phone', 'Email', 'In-Person', 'Video Call']);
const OUTCOMES = new Set(['Resolved', 'Follow-up Required', 'Escalated']);
const PRIORITIES = new Set(['Low', 'Med', 'High']);
const TASK_STATUSES = new Set(['Open', 'In-progress', 'Done']);
const COMPLAINT_STATUSES = ['Open', 'Investigating', 'Resolved', 'Closed'];

function issues(...items) {
  return items.filter(Boolean);
}

function validateGoal(body, partial = false) {
  const problems = [];
  if (!partial || body.goalType !== undefined) problems.push(!GOAL_TYPES.has(body.goalType) && { field: 'goalType', issue: 'must be Property, Retirement, Education or Other' });
  if (!partial || body.goalName !== undefined) problems.push((typeof body.goalName !== 'string' || body.goalName.trim() === '') && { field: 'goalName', issue: 'is required' });
  if (!partial || body.targetAmount !== undefined) problems.push((typeof body.targetAmount !== 'string' && typeof body.targetAmount !== 'number' || Number(body.targetAmount) <= 0) && { field: 'targetAmount', issue: 'must be greater than zero' });
  if (!partial || body.targetDate !== undefined) problems.push((typeof body.targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.targetDate)) && { field: 'targetDate', issue: 'must be YYYY-MM-DD' });
  if (body.currentAmount !== undefined) problems.push((!['string', 'number'].includes(typeof body.currentAmount) || !Number.isFinite(Number(body.currentAmount)) || Number(body.currentAmount) < 0) && { field: 'currentAmount', issue: 'must be a finite non-negative amount' });
  if (body.status !== undefined) problems.push(!GOAL_STATUSES.has(body.status) && { field: 'status', issue: 'must be Active, Completed or Cancelled' });
  return issues(...problems);
}

function validateInteraction(body) {
  const parsedFollowUpDate = typeof body.followUpDueDate === 'string' ? new Date(`${body.followUpDueDate}T00:00:00.000Z`) : null;
  const validFollowUpDate = /^\d{4}-\d{2}-\d{2}$/.test(body.followUpDueDate || '')
    && Number.isFinite(parsedFollowUpDate?.getTime())
    && parsedFollowUpDate.toISOString().slice(0, 10) === body.followUpDueDate;
  const followUpRequired = body.outcome === 'Follow-up Required' || (body.type === 'Complaint' && body.outcome !== 'Resolved');
  return issues(
    !INTERACTION_TYPES.has(body.type) && { field: 'type', issue: 'is invalid' },
    !CHANNELS.has(body.channel) && { field: 'channel', issue: 'is invalid' },
    !OUTCOMES.has(body.outcome) && { field: 'outcome', issue: 'is invalid' },
    (typeof body.notes !== 'string') && { field: 'notes', issue: 'must be text' },
    body.followUpPriority !== undefined && !PRIORITIES.has(body.followUpPriority) && { field: 'followUpPriority', issue: 'must be Low, Med or High' },
    followUpRequired && !validFollowUpDate && { field: 'followUpDueDate', issue: 'must be a valid YYYY-MM-DD date when a follow-up task is required' },
  );
}

function validateTask(body) {
  const parsedDate = typeof body.dueDate === 'string' ? new Date(`${body.dueDate}T00:00:00.000Z`) : null;
  const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate || '')
    && Number.isFinite(parsedDate?.getTime())
    && parsedDate.toISOString().slice(0, 10) === body.dueDate;
  return issues(
    !body.clientId && { field: 'clientId', issue: 'is required' },
    !body.assignedAgentId && { field: 'assignedAgentId', issue: 'is required' },
    !dueDate && { field: 'dueDate', issue: 'must be a valid YYYY-MM-DD date' },
    !PRIORITIES.has(body.priority) && { field: 'priority', issue: 'must be Low, Med or High' },
    body.status !== undefined && !TASK_STATUSES.has(body.status) && { field: 'status', issue: 'is invalid' },
  );
}

function nextComplaintStatus(current) {
  const index = COMPLAINT_STATUSES.indexOf(current);
  return index >= 0 ? COMPLAINT_STATUSES[index + 1] || null : null;
}

function resumeInvestigationStatus(current) {
  return current === 'Resolved' ? 'Investigating' : null;
}

module.exports = {
  COMPLAINT_STATUSES,
  validateGoal,
  validateInteraction,
  validateTask,
  nextComplaintStatus,
  resumeInvestigationStatus,
};
