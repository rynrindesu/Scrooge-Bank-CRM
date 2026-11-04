'use strict';
/** Query and path checks for the churn-score routes. Each throws VALIDATION_FAILED with details. */
const { AppError } = require('@crm/shared');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RISK_LEVELS = ['Low', 'Med', 'High', 'Unscored'];

function invalid(field, issue) {
  throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', [{ field, issue }]);
}

function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(field, 'must be a UUID');
  return value.toLowerCase();
}

function wholeNumber(value, field, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    invalid(field, `must be a whole number from 1 to ${max}`);
  }
  return Number(value);
}

/**
 * ?riskLevel=&page=&pageSize= (STD-API-08/09). riskLevel matches the enum ignoring case, so the
 * spec's ?riskLevel=high works; it comes back in the enum's own spelling.
 */
function listQuery(query) {
  for (const field of Object.keys(query)) {
    if (!['riskLevel', 'page', 'pageSize'].includes(field)) invalid(field, 'is not a supported query parameter');
  }
  let riskLevel;
  if (query.riskLevel !== undefined) {
    riskLevel = RISK_LEVELS.find((level) => typeof query.riskLevel === 'string' && level.toLowerCase() === query.riskLevel.toLowerCase());
    if (!riskLevel) invalid('riskLevel', `must be one of ${RISK_LEVELS.join(', ')}`);
  }
  const page = wholeNumber(query.page, 'page', 1, 100000);
  const pageSize = wholeNumber(query.pageSize, 'pageSize', 20, 100);
  return { riskLevel, page, pageSize };
}

/** Recalculation takes no body fields and no query (an empty JSON object or no body at all). */
function noInput(req) {
  if (Object.keys(req.query).length) invalid('query', 'Query parameters are not accepted');
  const body = req.body;
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
    invalid('body', 'must be empty');
  }
}


// The interaction an Agent logs when completing a churn task (interaction-service's own values).
const INTERACTION_TYPES = ['Complaint', 'Goal Discussion', 'Account Servicing', 'Financial Planning/Product Review', 'General Enquiry'];
const CHANNELS = ['Phone', 'Email', 'In-Person', 'Video Call'];
const OUTCOMES = ['Resolved', 'Follow-up Required', 'Escalated'];
const ACTION_FIELDS = ['clientId', 'taskId', 'interactionId', 'interactionType', 'channel', 'outcome', 'notes', 'matchedActions', 'otherAction'];
const MAX_NOTES = 4000;

/**
 * POST /api/scoring/actions body: what the Agent did when completing a churn follow-up task.
 *   { clientId, taskId, interactionId, interactionType, channel, outcome, notes,
 *     matchedActions?: [suggested action], otherAction?: boolean }
 */
function actionInput(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'must be a JSON object');
  for (const field of Object.keys(body)) if (!ACTION_FIELDS.includes(field)) invalid(field, 'is not supported');
  const details = [];
  const check = (ok, field, issue) => { if (!ok) details.push({ field, issue }); };
  for (const field of ['clientId', 'taskId', 'interactionId']) check(typeof body[field] === 'string' && UUID.test(body[field]), field, 'must be a UUID');
  check(INTERACTION_TYPES.includes(body.interactionType), 'interactionType', `must be one of ${INTERACTION_TYPES.join(', ')}`);
  check(CHANNELS.includes(body.channel), 'channel', `must be one of ${CHANNELS.join(', ')}`);
  check(OUTCOMES.includes(body.outcome), 'outcome', `must be one of ${OUTCOMES.join(', ')}`);
  check(typeof body.notes === 'string' && body.notes.trim() !== '' && body.notes.length <= MAX_NOTES, 'notes', `must be 1 to ${MAX_NOTES} characters`);
  const matched = body.matchedActions ?? [];
  check(Array.isArray(matched) && matched.length <= 10 && matched.every((a) => typeof a === 'string' && a.length <= 500), 'matchedActions', 'must be a list of suggested actions');
  check(body.otherAction === undefined || typeof body.otherAction === 'boolean', 'otherAction', 'must be true or false');
  if (details.length) throw new AppError('VALIDATION_FAILED', 'Check the supplied fields', details);
  return {
    clientId: body.clientId.toLowerCase(),
    taskId: body.taskId.toLowerCase(),
    interactionId: body.interactionId.toLowerCase(),
    interactionType: body.interactionType,
    channel: body.channel,
    outcome: body.outcome,
    notes: body.notes.trim(),
    matchedActions: [...new Set(matched)],
    otherAction: body.otherAction === true,
  };
}

/** GET /api/scoring/flagged ?agentId=&page=&pageSize= (agentId: Admins only). */
function flaggedQuery(query) {
  for (const field of Object.keys(query)) {
    if (!['agentId', 'page', 'pageSize'].includes(field)) invalid(field, 'is not a supported query parameter');
  }
  return {
    agentId: query.agentId === undefined ? undefined : uuid(query.agentId, 'agentId'),
    page: wholeNumber(query.page, 'page', 1, 100000),
    pageSize: wholeNumber(query.pageSize, 'pageSize', 20, 100),
  };
}

module.exports = { uuid, listQuery, noInput, actionInput, flaggedQuery, RISK_LEVELS };
