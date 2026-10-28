'use strict';
/**
 * What Agents did about High churn risk (Feature 4, IDT-80 and IDT-81). Every read and write is
 * audited in the same transaction.
 *
 *   record(actor, input)            an Agent completed a churn follow-up task: store what they did
 *   listForClient(actor, clientId)  every action recorded for one client, newest first
 *   flagged(actor, { agentId, page, pageSize })
 *       the clients that are High risk now, highest first, each with when it became High (its
 *       "flag"), the follow-up task for that flag and the actions recorded since; plus totals
 *
 * A flag starts at the first score of the client's current run of High scores (after its last
 * score below High), so a client that drops to Medium and comes back is a new flag with no
 * actions yet.
 */
const { AppError } = require('@crm/shared');
const { CURRENT_SCORES, iso } = require('./scores');

const NOTES_EXCERPT = 500;
const ACTIONS_PER_FLAG = 5;

/** Same rule as the frontend: all suggestions -> Yes, some -> Partly, only "something else" -> No. */
function matchedFrom(suggested, ticked, otherAction) {
  if (ticked.length === 0) return otherAction ? 'No' : null;
  return ticked.length === suggested.length && !otherAction ? 'Yes' : 'Partly';
}

const list = (value) => (Array.isArray(value) ? value : []);

/** The API shape of a risk_action row. */
function toAction(row) {
  return {
    actionId: row.action_id,
    clientId: row.client_id,
    taskId: row.task_id,
    interactionId: row.interaction_id,
    agentId: row.agent_id,
    interactionType: row.interaction_type,
    channel: row.channel,
    outcome: row.outcome,
    notes: row.notes_excerpt,
    suggestedActions: list(row.suggested_actions),
    matchedActions: list(row.matched_actions),
    otherAction: row.other_action,
    matched: row.matched,
    riskLevel: row.risk_level,
    riskScore: row.risk_score == null ? null : Number(row.risk_score),
    createdAt: iso(row.created_at),
  };
}

// The current High scores, with each one's flag start and the follow-up task recorded since.
const FLAGGED = (filter) => `
  WITH current AS (${CURRENT_SCORES}),
  high AS (SELECT * FROM current WHERE risk_level = 'High' ${filter})
  SELECT h.client_id, h.assigned_agent_id, h.risk_score, h.risk_level, h.calculated_at, h.suggested_actions,
         f.flagged_at, t.task_id::text AS flag_task_id,
         (SELECT count(*)::int FROM risk_action a
           WHERE a.client_id = h.client_id::uuid AND a.created_at >= f.flagged_at) AS action_count
  FROM high h
  CROSS JOIN LATERAL (
    SELECT min(s.calculated_at) AS flagged_at FROM client_risk_score s
    WHERE s.client_id = h.client_id::uuid AND s.risk_level = 'High'
      AND s.calculated_at > coalesce((SELECT max(n.calculated_at) FROM client_risk_score n
                                      WHERE n.client_id = h.client_id::uuid AND n.risk_level <> 'High'), '-infinity')
  ) f
  LEFT JOIN LATERAL (
    SELECT s.task_id FROM client_risk_score s
    WHERE s.client_id = h.client_id::uuid AND s.task_id IS NOT NULL AND s.calculated_at >= f.flagged_at
    ORDER BY s.calculated_at DESC LIMIT 1
  ) t ON true`;

/** @param {{ withTransaction: Function, writeAudit: Function }} db  @crm/shared, or a fake in tests */
function createActions(db) {
  async function record(actor, input) {
    return db.withTransaction(async (tx) => {
      // The task must be the follow-up task of one of this client's High scores.
      const { rows: [score] } = await tx.query(
        `SELECT score_id, risk_level, risk_score, suggested_actions FROM client_risk_score
         WHERE client_id = $1 AND task_id = $2 ORDER BY calculated_at DESC LIMIT 1`,
        [input.clientId, input.taskId],
      );
      if (!score) throw new AppError('NOT_FOUND', 'This task is not a churn follow-up task for this client');

      const suggested = list(score.suggested_actions);
      const unknown = input.matchedActions.filter((a) => !suggested.includes(a));
      if (unknown.length) {
        throw new AppError('VALIDATION_FAILED', 'Check the supplied fields',
          [{ field: 'matchedActions', issue: 'must be suggested actions of this churn score' }]);
      }
      const matched = matchedFrom(suggested, input.matchedActions, input.otherAction);

      // ON CONFLICT: a task is completed once, and an interaction belongs to one task.
      const { rows: [row] } = await tx.query(
        `INSERT INTO risk_action (client_id, score_id, task_id, interaction_id, agent_id, interaction_type, channel,
           outcome, notes_excerpt, suggested_actions, matched_actions, other_action, matched, risk_level, risk_score)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT DO NOTHING RETURNING *`,
        [input.clientId, score.score_id, input.taskId, input.interactionId, actor.userId, input.interactionType,
          input.channel, input.outcome, input.notes.slice(0, NOTES_EXCERPT) || null, JSON.stringify(suggested),
          JSON.stringify(input.matchedActions), input.otherAction, matched, score.risk_level, score.risk_score],
      );
      if (!row) {
        // A retry of the same completion (same task, interaction and Agent) gets the saved record back.
        const { rows: [saved] } = await tx.query('SELECT * FROM risk_action WHERE task_id = $1', [input.taskId]);
        if (saved && saved.interaction_id === input.interactionId && saved.agent_id === actor.userId) {
          return { action: toAction(saved), created: false };
        }
        throw new AppError('DUPLICATE', 'An action is already recorded for this task');
      }
      await db.writeAudit(tx, {
        crudAction: 'Create',
        entityId: row.action_id,
        afterValue: { clientId: input.clientId, taskId: input.taskId, interactionId: input.interactionId, scoreId: score.score_id, matched },
        agentId: actor.userId,
      });
      return { action: toAction(row), created: true };
    });
  }

  async function listForClient(actor, clientId) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM risk_action WHERE client_id = $1 ORDER BY created_at DESC, action_id', [clientId]);
      await db.writeAudit(tx, { crudAction: 'Read', entityId: clientId, afterValue: { list: 'riskActions', count: rows.length }, agentId: actor.userId });
      return { items: rows.map(toAction) };
    });
  }

  async function flagged(actor, { agentId, page, pageSize }) {
    const params = agentId ? [agentId] : [];
    const filter = agentId ? 'AND assigned_agent_id = $1' : '';
    return db.withTransaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const { rows } = await tx.query(
        `${FLAGGED(filter)} ORDER BY h.risk_score DESC, h.client_id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      );
      const { rows: [summary] } = await tx.query(
        `SELECT count(*)::int AS flagged,
                count(*) FILTER (WHERE flag_task_id IS NOT NULL)::int AS with_task,
                count(*) FILTER (WHERE action_count > 0)::int AS actioned
         FROM (${FLAGGED(filter)}) f`,
        params,
      );
      const actions = new Map(rows.map((r) => [r.client_id, []]));
      if (rows.length) {
        const { rows: found } = await tx.query(
          `SELECT a.* FROM risk_action a
           JOIN unnest($1::uuid[], $2::timestamptz[]) AS f(client_id, flagged_at) ON f.client_id = a.client_id
           WHERE a.created_at >= f.flagged_at
           ORDER BY a.created_at DESC, a.action_id`,
          [rows.map((r) => r.client_id), rows.map((r) => r.flagged_at)],
        );
        for (const a of found) {
          const forClient = actions.get(a.client_id);
          if (forClient && forClient.length < ACTIONS_PER_FLAG) forClient.push(toAction(a));
        }
      }
      await db.writeAudit(tx, {
        crudAction: 'Read',
        entityId: 'churn-flags:list',
        agentId: actor.userId,
        afterValue: { ...(agentId && { agentId }), page, pageSize },
      });
      return {
        items: rows.map((r) => ({
          clientId: r.client_id,
          assignedAgentId: r.assigned_agent_id,
          riskScore: Number(r.risk_score),
          riskLevel: r.risk_level,
          calculatedAt: iso(r.calculated_at),
          flaggedAt: iso(r.flagged_at),
          taskId: r.flag_task_id ?? null,
          suggestedActions: list(r.suggested_actions),
          actionCount: r.action_count,
          actionsTaken: actions.get(r.client_id) || [],
        })),
        page,
        pageSize,
        totalItems: summary.flagged,
        summary: {
          flagged: summary.flagged,
          withTask: summary.with_task,
          actioned: summary.actioned,
          awaitingAction: summary.flagged - summary.actioned,
        },
      };
    });
  }

  return { record, listForClient, flagged };
}

module.exports = { createActions, matchedFrom, toAction };
