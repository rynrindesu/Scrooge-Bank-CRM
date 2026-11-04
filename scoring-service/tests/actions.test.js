'use strict';
/**
 * Actions Taken and flagged clients (IDT-80, IDT-81) through real HTTP, with a fake database and
 * client-service lookup:
 *   - POST /api/scoring/actions: Agents only, for their own client and a real churn task; the
 *     "matched" value; suggestions it did not make are refused; a retry returns the saved record;
 *     another completion of the same task is 409; audited
 *   - GET /api/scoring/clients/:id/actions: an Agent's own client, or any for an Admin; audited
 *   - GET /api/scoring/flagged: Admin any Agent, an Agent only their own; summary; audited
 */
process.env.SERVICE_NAME = 'scoring-service';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'svc-client';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { matchedFrom } = require('../src/actions');

const AGENT = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENT = '33333333-3333-4333-8333-333333333333';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CLIENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const INTERACTION = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const SCORE = '44444444-4444-4444-8444-444444444444';
const ACTION = '55555555-5555-4555-8555-555555555555';

const tokens = {
  agent: { sub: AGENT, username: 'agent', 'cognito:groups': ['Agent'], client_id: 'web' },
  admin: { sub: ADMIN, username: 'admin', 'cognito:groups': ['Admin'], client_id: 'web' },
  service: { client_id: 'svc-client', scope: 'crm/internal' },
};
const verifier = { verify: async (token) => { if (!tokens[token]) throw new Error('bad'); return tokens[token]; } };
const clients = { [CLIENT]: { assignedAgentId: AGENT, status: 'Active' }, [OTHER_CLIENT]: { assignedAgentId: OTHER_AGENT, status: 'Active' } };

const SUGGESTED = ['Call the client', 'Review their savings options'];
const actionRow = (over = {}) => ({
  action_id: ACTION, client_id: CLIENT, task_id: TASK, interaction_id: INTERACTION, agent_id: AGENT,
  interaction_type: 'General Enquiry', channel: 'Phone', outcome: 'Resolved', notes_excerpt: 'Called them.',
  suggested_actions: SUGGESTED, matched_actions: ['Call the client'], other_action: false, matched: 'Partly',
  risk_level: 'High', risk_score: '0.8123', created_at: new Date('2026-10-26T02:00:00Z'), ...over,
});

/** A fake database that answers each statement by what it starts with. */
function fakeDb({ score = { score_id: SCORE, risk_level: 'High', risk_score: '0.8123', suggested_actions: SUGGESTED }, inserted = true, saved = null, flagged = [] } = {}) {
  const state = { queries: [], audits: [] };
  const answer = (sql, params) => {
    if (/^SELECT score_id/.test(sql)) return score ? [score] : [];
    if (/^INSERT INTO risk_action/.test(sql)) return inserted ? [actionRow({ matched: params[12], matched_actions: JSON.parse(params[10]), other_action: params[11] })] : [];
    if (/^SELECT \* FROM risk_action WHERE task_id/.test(sql)) return saved ? [saved] : [];
    if (/^SELECT \* FROM risk_action WHERE client_id/.test(sql)) return [actionRow()];
    if (/AS flagged,/.test(sql)) return [{ flagged: flagged.length, with_task: flagged.filter((f) => f.flag_task_id).length, actioned: flagged.filter((f) => f.action_count).length }];
    if (/WITH current AS/.test(sql)) return flagged;
    if (/^SELECT a\.\* FROM risk_action a/.test(sql)) return flagged.some((f) => f.action_count) ? [actionRow()] : [];
    return [];
  };
  state.db = {
    withTransaction: async (fn) => fn({ query: async (sql, params) => { state.queries.push({ sql: sql.trim(), params }); return { rows: answer(sql.trim(), params) }; } }),
    writeAudit: async (tx, entry) => { assert.equal(typeof tx.query, 'function', 'audited in the same transaction'); state.audits.push(entry); },
  };
  return state;
}

async function start(t, db = fakeDb()) {
  const app = createApp({
    verifier, checkActive: async () => true, db: db.db,
    findClient: async (id) => clients[id] || null,
    queueRun: async () => {},
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (path, token, { method = 'GET', body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { call, db };
}

const completion = (over = {}) => ({
  clientId: CLIENT, taskId: TASK, interactionId: INTERACTION, interactionType: 'General Enquiry', channel: 'Phone',
  outcome: 'Resolved', notes: 'Called them.', matchedActions: ['Call the client'], ...over,
});

test('the matched rule', () => {
  assert.equal(matchedFrom(SUGGESTED, SUGGESTED, false), 'Yes');
  assert.equal(matchedFrom(SUGGESTED, ['Call the client'], false), 'Partly');
  assert.equal(matchedFrom(SUGGESTED, SUGGESTED, true), 'Partly', 'all suggestions plus something else');
  assert.equal(matchedFrom(SUGGESTED, [], true), 'No');
  assert.equal(matchedFrom(SUGGESTED, [], false), null, 'optional: not said');
});

test('an Agent records what they did for their client\'s churn task: 201, Partly, audited', async (t) => {
  const { call, db } = await start(t);
  const res = await call('/api/scoring/actions', 'agent', { method: 'POST', body: completion() });
  assert.equal(res.status, 201);
  assert.equal(res.body.matched, 'Partly');
  assert.deepEqual(res.body.suggestedActions, SUGGESTED);
  const insert = db.queries.find((q) => q.sql.startsWith('INSERT INTO risk_action'));
  assert.equal(insert.params[1], SCORE, 'linked to the score the task was created for');
  assert.equal(insert.params[4], AGENT);
  assert.deepEqual(db.audits, [{
    crudAction: 'Create', entityId: ACTION, agentId: AGENT,
    afterValue: { clientId: CLIENT, taskId: TASK, interactionId: INTERACTION, scoreId: SCORE, matched: 'Partly' },
  }]);
});

test('only Agents record actions, only for their own client, and only for a churn task', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('/api/scoring/actions', 'admin', { method: 'POST', body: completion() })).status, 403);
  assert.equal((await call('/api/scoring/actions', 'service', { method: 'POST', body: completion() })).status, 403);
  assert.equal((await call('/api/scoring/actions', 'agent', { method: 'POST', body: completion({ clientId: OTHER_CLIENT }) })).status, 404);
  const { call: noScore } = await start(t, fakeDb({ score: null }));
  const res = await noScore('/api/scoring/actions', 'agent', { method: 'POST', body: completion() });
  assert.equal(res.status, 404);
  assert.match(res.body.error.message, /not a churn follow-up task/);
});

test('bad input and suggestions the score never made are 400', async (t) => {
  const { call } = await start(t);
  const bad = await call('/api/scoring/actions', 'agent', { method: 'POST', body: completion({ channel: 'Fax', notes: ' ', extra: 1 }) });
  assert.equal(bad.status, 400);
  const invented = await call('/api/scoring/actions', 'agent', { method: 'POST', body: completion({ matchedActions: ['Offer a bonus'] }) });
  assert.equal(invented.status, 400);
  assert.equal(invented.body.error.details[0].field, 'matchedActions');
});

test('a retry of the same completion returns the saved record (200); another completion of the task is 409', async (t) => {
  const { call: retry } = await start(t, fakeDb({ inserted: false, saved: actionRow() }));
  const same = await retry('/api/scoring/actions', 'agent', { method: 'POST', body: completion() });
  assert.equal(same.status, 200);
  assert.equal(same.body.actionId, ACTION);
  const { call: other } = await start(t, fakeDb({ inserted: false, saved: actionRow({ interaction_id: '66666666-6666-4666-8666-666666666666' }) }));
  const dup = await other('/api/scoring/actions', 'agent', { method: 'POST', body: completion() });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'DUPLICATE');
});

test('a client\'s actions: their Agent or an Admin, audited; another Agent\'s client is 404', async (t) => {
  const { call, db } = await start(t);
  const res = await call(`/api/scoring/clients/${CLIENT}/actions`, 'agent');
  assert.equal(res.status, 200);
  assert.equal(res.body.items[0].notes, 'Called them.');
  assert.equal((await call(`/api/scoring/clients/${CLIENT}/actions`, 'admin')).status, 200);
  assert.equal((await call(`/api/scoring/clients/${OTHER_CLIENT}/actions`, 'agent')).status, 404);
  assert.deepEqual(db.audits[0], { crudAction: 'Read', entityId: CLIENT, afterValue: { list: 'riskActions', count: 1 }, agentId: AGENT });
});

test('flagged clients: Admin for any Agent, an Agent only their own, with Actions Taken and totals', async (t) => {
  const flagged = [
    { client_id: CLIENT, assigned_agent_id: AGENT, risk_score: '0.9', risk_level: 'High', calculated_at: new Date('2026-10-26T01:00:00Z'), suggested_actions: SUGGESTED, flagged_at: new Date('2026-10-25T01:00:00Z'), flag_task_id: TASK, action_count: 1 },
    { client_id: OTHER_CLIENT, assigned_agent_id: OTHER_AGENT, risk_score: '0.8', risk_level: 'High', calculated_at: new Date('2026-10-26T01:00:00Z'), suggested_actions: [], flagged_at: new Date('2026-10-26T01:00:00Z'), flag_task_id: null, action_count: 0 },
  ];
  const { call, db } = await start(t, fakeDb({ flagged }));
  const admin = await call('/api/scoring/flagged', 'admin');
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body.summary, { flagged: 2, withTask: 1, actioned: 1, awaitingAction: 1 });
  assert.equal(admin.body.items[0].flaggedAt, '2026-10-25T01:00:00.000Z');
  assert.equal(admin.body.items[0].actionsTaken.length, 1);
  assert.deepEqual(admin.body.items[1].actionsTaken, []);
  assert.equal(db.audits.at(-1).entityId, 'churn-flags:list');

  await call(`/api/scoring/flagged?agentId=${OTHER_AGENT}`, 'admin');
  assert.deepEqual(db.queries.findLast((q) => /OFFSET/.test(q.sql)).params, [OTHER_AGENT, 20, 0]);

  await call('/api/scoring/flagged', 'agent');
  assert.deepEqual(db.queries.findLast((q) => /OFFSET/.test(q.sql)).params, [AGENT, 20, 0], 'an Agent is scoped to themselves');
  assert.equal((await call(`/api/scoring/flagged?agentId=${OTHER_AGENT}`, 'agent')).status, 404);
  assert.equal((await call('/api/scoring/flagged?sort=x', 'admin')).status, 400);
});
