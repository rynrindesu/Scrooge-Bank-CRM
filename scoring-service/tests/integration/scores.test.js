'use strict';
/**
 * The churn-score reads against a REAL PostgreSQL: the team's setup SQL and scoring-service/migrations,
 * connected as scoring_svc (the Lambda's test-env on port 5434). Run with:
 *   npm run test:integration --workspace scoring-service
 *
 * Checks what the unit tests can only fake: that the "current score" SQL runs, picks each client's
 * newest score, drops clients left out of the last completed full run, keeps a newer single-client
 * recalculation, orders by risk with Unscored last, filters and pages, and that each read leaves
 * one row in scoring.audit_log.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('@crm/shared');
const { createScores } = require('../../src/scores');

const AGENT_A = '11111111-1111-4111-8111-111111111111';
const AGENT_B = '33333333-3333-4333-8333-333333333333';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const client = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const run = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const C1 = client(1); // Low in the old run, High in the last full run
const C2 = client(2); // Med
const C3 = client(3); // only in the old full run (deactivated since): not current
const C4 = client(4); // Low in the last full run, then High in a single-client recalculation
const C5 = client(5); // Unscored
const scores = createScores(shared);

async function insertRun(id, startedAt, clientId = null) {
  await shared.query(
    `INSERT INTO scoring_run (run_id, run_date, as_of, triggered_by, requested_by, client_id, total_clients, total_pages,
       pages_done, status, started_at, finished_at)
     VALUES ($1, $2::timestamptz::date, $2, $3, $4, $5, 1, 1, 1, 'Completed', $2, $2::timestamptz + interval '5 minutes')`,
    [id, startedAt, clientId ? 'Admin' : 'Scheduled', clientId ? ADMIN : null, clientId],
  );
}

async function insertScore(clientId, runId, agentId, level, riskScore, calculatedAt) {
  const unscored = level === 'Unscored';
  await shared.query(
    `INSERT INTO client_risk_score (client_id, run_id, assigned_agent_id, risk_score, risk_level, based_on_account_count,
       reasons, suggested_actions, model_version, calculated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'churn-lr-v1', $9)`,
    [clientId, runId, agentId, unscored ? null : riskScore, level, unscored ? 0 : 2,
      level === 'High' ? JSON.stringify(['No recent transactions']) : null,
      level === 'High' ? JSON.stringify(['Call the client']) : null, calculatedAt],
  );
}

test.before(async () => {
  await insertRun(run(1), '2026-10-20T18:00:00Z');
  await insertRun(run(2), '2026-10-23T18:00:00Z');
  await insertRun(run(3), '2026-10-24T03:00:00Z', C4);
  await insertScore(C1, run(1), AGENT_A, 'Low', '0.1000', '2026-10-20T18:01:00Z');
  await insertScore(C3, run(1), AGENT_A, 'High', '0.9500', '2026-10-20T18:01:00Z');
  await insertScore(C1, run(2), AGENT_A, 'High', '0.8000', '2026-10-23T18:01:00Z');
  await insertScore(C2, run(2), AGENT_A, 'Med', '0.4000', '2026-10-23T18:01:00Z');
  await insertScore(C4, run(2), AGENT_B, 'Low', '0.2000', '2026-10-23T18:01:00Z');
  await insertScore(C5, run(2), AGENT_A, 'Unscored', null, '2026-10-23T18:01:00Z');
  await insertScore(C4, run(3), AGENT_B, 'High', '0.9000', '2026-10-24T03:01:00Z');
});

test.after(() => shared.closePool());

const ids = (page) => page.items.map((i) => i.clientId);

test('an Agent\'s list: current scores only, highest risk first, Unscored last', async () => {
  const page = await scores.list(AGENT_A, { agentId: AGENT_A, page: 1, pageSize: 20 });
  assert.deepEqual(ids(page), [C1, C2, C5]);
  assert.equal(page.totalItems, 3);
  assert.equal(page.items[0].riskLevel, 'High', 'the newest score, not the old Low one');
  assert.equal(page.items[0].riskScore, 0.8);
  assert.deepEqual(page.items[0].reasons, ['No recent transactions']);
  assert.equal(page.items[2].riskScore, null);
  assert.match(page.items[0].calculatedAt, /^2026-10-23T18:01:00\.000Z$/);
});

test('?riskLevel=High across all Agents keeps a newer single-client recalculation', async () => {
  const page = await scores.list(ADMIN, { riskLevel: 'High', page: 1, pageSize: 20 });
  assert.deepEqual(ids(page), [C4, C1]);
  assert.equal(page.items[0].assignedAgentId, AGENT_B);
});

test('paging and the total agree', async () => {
  const page = await scores.list(ADMIN, { page: 2, pageSize: 2 });
  assert.equal(page.totalItems, 4);
  assert.deepEqual(ids(page), [C2, C5]);
});

test('a single client\'s newest score is returned, even when it is not on the current lists', async () => {
  assert.equal((await scores.latestForClient(ADMIN, C3)).riskScore, 0.95);
  assert.equal((await scores.latestForClient(ADMIN, C4)).riskLevel, 'High');
  assert.equal(await scores.latestForClient(ADMIN, client(99)), null);
});

test('each read leaves one Read row in scoring.audit_log', async () => {
  const count = async () => (await shared.query(
    "SELECT count(*)::int AS n FROM audit_log WHERE crud_action = 'Read' AND agent_id = $1", [AGENT_B])).rows[0].n;
  const before = await count();
  await scores.latestForClient(AGENT_B, C4);
  await scores.list(AGENT_B, { agentId: AGENT_B, page: 1, pageSize: 20 });
  assert.equal(await count(), before + 2);
  const { rows } = await shared.query(
    'SELECT entity_id FROM audit_log WHERE agent_id = $1 ORDER BY 1', [AGENT_B]);
  assert.deepEqual(rows.map((r) => r.entity_id).sort(), [C4, 'churn-scores:list'].sort());
});
