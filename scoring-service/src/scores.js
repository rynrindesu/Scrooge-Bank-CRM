'use strict';
/**
 * Reads churn scores from the scoring schema (written by the crm-scoring Lambda). Every read is
 * client data, so each one writes a Read audit entry in the same transaction.
 *
 *   latestForClient(actorId, clientId)          the client's newest score, or null
 *   list(actorId, { agentId?, riskLevel?, page, pageSize })
 *       the current score of each client, highest risk first: one Agent's clients, or all of them
 *
 * "Current" is each client's newest score, provided it is no older than the last completed full run.
 * A client that was left out of that run (deactivated, or reassigned away and back) would otherwise
 * stay on the at-risk lists with a stale score. Before any full run has completed, every client's
 * newest score counts. A single-client recalculation after the full run is newer, so it counts.
 */

const scoreColumns = (t) => `
  ${t}.client_id::text AS client_id, ${t}.assigned_agent_id::text AS assigned_agent_id, ${t}.risk_score, ${t}.risk_level,
  ${t}.based_on_account_count, ${t}.reasons, ${t}.suggested_actions, ${t}.reasoning, ${t}.model_version, ${t}.calculated_at,
  ${t}.reasoning_generated_at, ${t}.task_id::text AS task_id`;

const CURRENT_SCORES = `
  WITH last_full_run AS (
    SELECT max(started_at) AS started_at FROM scoring_run WHERE client_id IS NULL AND status = 'Completed'
  ), latest AS (
    SELECT DISTINCT ON (s.client_id) s.*, r.started_at AS run_started_at
    FROM client_risk_score s JOIN scoring_run r ON r.run_id = s.run_id
    ORDER BY s.client_id, s.calculated_at DESC, s.score_id DESC
  )
  SELECT ${scoreColumns('latest')}
  FROM latest, last_full_run
  WHERE (last_full_run.started_at IS NULL OR latest.run_started_at >= last_full_run.started_at)`;

const iso = (value) => (value == null ? null : new Date(value).toISOString());

/** The API shape (Feature 4 ClientRiskScore). riskScore is the model's probability, 0 to 1. */
function toScore(row) {
  return {
    clientId: row.client_id,
    assignedAgentId: row.assigned_agent_id,
    riskScore: row.risk_score == null ? null : Number(row.risk_score),
    riskLevel: row.risk_level,
    basedOnAccountCount: row.based_on_account_count,
    reasons: row.reasons ?? null,
    suggestedActions: row.suggested_actions ?? null,
    reasoning: row.reasoning ?? null,
    modelVersion: row.model_version,
    calculatedAt: iso(row.calculated_at),
    // High only: when the reasoning was written (it is reused for up to REASONING_TTL_DAYS), and the
    // follow-up task created for it, so the frontend can match a churn task to this score.
    reasoningGeneratedAt: iso(row.reasoning_generated_at),
    taskId: row.task_id ?? null,
  };
}

/** @param {{ withTransaction: Function, writeAudit: Function }} db  @crm/shared, or a fake in tests */
function createScores(db) {
  async function latestForClient(actorId, clientId) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT ${scoreColumns('s')} FROM client_risk_score s
         WHERE s.client_id = $1
         ORDER BY s.calculated_at DESC, s.score_id DESC
         LIMIT 1`,
        [clientId],
      );
      await db.writeAudit(tx, { crudAction: 'Read', entityId: clientId, agentId: actorId });
      return rows[0] ? toScore(rows[0]) : null;
    });
  }

  async function list(actorId, { agentId, riskLevel, page, pageSize }) {
    const params = [];
    const where = [];
    const add = (clause, value) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (agentId) add('assigned_agent_id = ?', agentId); // text: the current scores select it as text
    if (riskLevel) add('risk_level = ?', riskLevel);
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';

    return db.withTransaction(async (tx) => {
      // One snapshot, so the count and the page agree while a run is writing.
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const { rows } = await tx.query(
        `SELECT * FROM (${CURRENT_SCORES}) current ${filter}
         ORDER BY risk_score DESC NULLS LAST, client_id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      );
      const { rows: totals } = await tx.query(
        `SELECT count(*)::integer AS total FROM (${CURRENT_SCORES}) current ${filter}`,
        params,
      );
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'churn-scores:list',
        agentId: actorId,
        afterValue: { ...(agentId && { agentId }), ...(riskLevel && { riskLevel }), page, pageSize },
      });
      return { items: rows.map(toScore), page, pageSize, totalItems: totals[0].total };
    });
  }

  return { latestForClient, list };
}

module.exports = { createScores, toScore, CURRENT_SCORES, iso };
