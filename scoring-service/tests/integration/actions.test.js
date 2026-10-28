'use strict';
/**
 * Actions Taken and flagged clients (IDT-80, IDT-81) against a REAL PostgreSQL with
 * scoring-service/migrations applied (004_risk_action.sql included), connected as scoring_svc.
 * Run with:  npm run test:integration --workspace scoring-service
 *
 * Checks what the unit tests can only fake: the insert and its constraints, retries and duplicates,
 * and the flag SQL: a flag starts at the client's current run of High scores, its task is the one
 * recorded since, and an action from an earlier flag does not count for the current one.
 *
 * It starts and ends with empty scoring tables, so the other integration file keeps its own data
 * (the runner runs the files one at a time).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const { createActions } = require('../../src/actions');

const AGENT = '77777777-7777-4777-8777-777777777777';
const actor = { userId: AGENT, role: 'Agent' };
const id = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const D1 = id('dddddddd', 1); // Low, then High twice (one task): flagged since the first High
const D2 = id('dddddddd', 2); // High (task), Medium, High again (new task): a new flag
const D3 = id('dddddddd', 3); // High with no task yet
const R1 = id('cccccccc', 11);
const R2 = id('cccccccc', 12);
const R3 = id('cccccccc', 13);
const T1 = id('eeeeeeee', 1);
const T2 = id('eeeeeeee', 2);
const T3 = id('eeeeeeee', 3);
const SUGGESTED = ['Call the client', 'Review their savings options'];
const actions = createActions(shared);

async function empty() {
  await shared.query('TRUNCATE risk_action, client_risk_score, scoring_run_page, scoring_run');
}

async function insertRun(runId, startedAt) {
  await shared.query(
    `INSERT INTO scoring_run (run_id, run_date, as_of, triggered_by, total_clients, total_pages, pages_done, status, started_at, finished_at)
     VALUES ($1, $2::timestamptz::date, $2, 'Scheduled', 3, 1, 1, 'Completed', $2, $2::timestamptz + interval '5 minutes')`,
    [runId, startedAt],
  );
}

async function insertScore(clientId, runId, level, riskScore, calculatedAt, taskId = null) {
  const high = level === 'High';
  await shared.query(
    `INSERT INTO client_risk_score (client_id, run_id, assigned_agent_id, risk_score, risk_level, based_on_account_count,
       reasons, suggested_actions, model_version, calculated_at, task_id, task_created)
     VALUES ($1, $2, $3, $4, $5, 1, $6, $7, 'churn-lr-v1', $8, $9, $10)`,
    [clientId, runId, AGENT, riskScore, level, high ? JSON.stringify(['No recent transactions']) : null,
      high ? JSON.stringify(SUGGESTED) : null, calculatedAt, taskId, taskId ? true : null],
  );
}

const completion = (over = {}) => ({
  clientId: D1, taskId: T1, interactionId: id('ffffffff', 1), interactionType: 'General Enquiry', channel: 'Phone',
  outcome: 'Resolved', notes: 'Called the client about the drop in deposits.', matchedActions: ['Call the client'], otherAction: false, ...over,
});

test.before(async () => {
  await empty();
  await insertRun(R1, '2026-10-20T18:00:00Z');
  await insertRun(R2, '2026-10-21T18:00:00Z');
  await insertRun(R3, '2026-10-22T18:00:00Z');
  await insertScore(D1, R1, 'Low', '0.2000', '2026-10-20T18:01:00Z');
  await insertScore(D1, R2, 'High', '0.8000', '2026-10-21T18:01:00Z', T1);
  await insertScore(D1, R3, 'High', '0.8500', '2026-10-22T18:01:00Z', T1); // interaction-service's cooldown reused T1
  await insertScore(D2, R1, 'High', '0.7500', '2026-10-20T18:01:00Z', T2);
  await insertScore(D2, R2, 'Med', '0.5000', '2026-10-21T18:01:00Z');
  await insertScore(D2, R3, 'High', '0.9000', '2026-10-22T18:01:00Z', T3);
  await insertScore(D3, R3, 'High', '0.7200', '2026-10-22T18:01:00Z');
  // D2's earlier flag was acted on before it dropped to Medium.
  const { rows: [old] } = await shared.query("SELECT score_id FROM client_risk_score WHERE client_id = $1 AND run_id = $2", [D2, R1]);
  await shared.query(
    `INSERT INTO risk_action (client_id, score_id, task_id, interaction_id, agent_id, interaction_type, channel, outcome,
       suggested_actions, matched_actions, matched, risk_level, risk_score, created_at)
     VALUES ($1, $2, $3, $4, $5, 'General Enquiry', 'Phone', 'Resolved', $6, '[]', NULL, 'High', 0.75, '2026-10-21T02:00:00Z')`,
    [D2, old.score_id, T2, id('ffffffff', 9), AGENT, JSON.stringify(SUGGESTED)],
  );
});

test.after(async () => {
  await empty();
  await shared.closePool();
});

test('recording an action: linked to the task\'s latest score, Partly, audited; a retry returns it; another completion is DUPLICATE', async () => {
  const first = await actions.record(actor, completion());
  assert.equal(first.created, true);
  assert.equal(first.action.matched, 'Partly');
  assert.equal(first.action.riskScore, 0.85, 'the newest score that carries T1');
  assert.deepEqual(first.action.suggestedActions, SUGGESTED);

  const retry = await actions.record(actor, completion());
  assert.equal(retry.created, false);
  assert.equal(retry.action.actionId, first.action.actionId);

  await assert.rejects(actions.record(actor, completion({ interactionId: id('ffffffff', 2) })), { code: 'DUPLICATE' });
  await assert.rejects(actions.record(actor, completion({ taskId: id('eeeeeeee', 99) })), { code: 'NOT_FOUND' });
  await assert.rejects(actions.record(actor, completion({ clientId: D2, taskId: T3, interactionId: id('ffffffff', 3), matchedActions: ['Offer a bonus'] })), { code: 'VALIDATION_FAILED' });

  const { rows } = await shared.query("SELECT count(*)::int AS n FROM audit_log WHERE crud_action = 'Create' AND entity_id = $1", [first.action.actionId]);
  assert.equal(rows[0].n, 1, 'one audit row; the retry wrote none');
});

test('flagged: flag start, task and Actions Taken per client, highest first, with totals', async () => {
  const page = await actions.flagged(actor, { agentId: AGENT, page: 1, pageSize: 20 });
  assert.deepEqual(page.items.map((i) => i.clientId), [D2, D1, D3]);
  const [d2, d1, d3] = page.items;

  assert.equal(d1.flaggedAt, '2026-10-21T18:01:00.000Z', 'D1 has been High since R2');
  assert.equal(d1.taskId, T1);
  assert.equal(d1.actionCount, 1);
  assert.equal(d1.actionsTaken[0].notes, 'Called the client about the drop in deposits.');

  assert.equal(d2.flaggedAt, '2026-10-22T18:01:00.000Z', 'back to High after Medium: a new flag');
  assert.equal(d2.taskId, T3, 'the task for the new flag, not the old T2');
  assert.equal(d2.actionCount, 0, 'the action on the earlier flag does not count');
  assert.deepEqual(d2.actionsTaken, []);

  assert.equal(d3.taskId, null);
  assert.deepEqual(page.summary, { flagged: 3, withTask: 2, actioned: 1, awaitingAction: 2 });
  assert.equal(page.totalItems, 3);

  const second = await actions.flagged(actor, { agentId: AGENT, page: 2, pageSize: 2 });
  assert.deepEqual(second.items.map((i) => i.clientId), [D3]);
});

test('a client\'s history keeps every flag\'s actions, newest first; reads are audited', async () => {
  const { items } = await actions.listForClient(actor, D2);
  assert.equal(items.length, 1);
  assert.equal(items[0].taskId, T2);
  const { rows } = await shared.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE crud_action = 'Read' AND agent_id = $1 AND entity_id IN ($2, 'churn-flags:list')", [AGENT, D2]);
  assert.ok(rows[0].n >= 3);
});
