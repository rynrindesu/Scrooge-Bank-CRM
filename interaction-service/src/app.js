'use strict';

const express = require('express');
const db = require('@crm/shared');
const {
  AppError, asyncHandler, authenticate, cors, errorHandler, health,
  idempotency, notFoundHandler, requestId, requireRole, requireService,
  withTransaction, writeAudit, auditChanges,
} = db;
const { validateGoal, validateInteraction, validateTask, nextComplaintStatus } = require('./validation');
const { createSnapshotHandler, createCaseSummaryHandler } = require('./snapshot');

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 100;

function actorId(req) {
  return req.user?.userId || `service:${req.caller?.clientId || 'unknown'}`;
}

function pagination(query) {
  const page = Math.max(1, Number.parseInt(query.page || '1', 10));
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.parseInt(query.pageSize || String(PAGE_SIZE_DEFAULT), 10)));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function pageResult(items, page, pageSize, totalItems) {
  return { items, page, pageSize, totalItems };
}

function mapGoal(row) {
  const currentAmount = String(row.current_amount);
  const targetAmount = String(row.target_amount);
  const progressPercentage = Math.min(100, Math.max(0, Number(targetAmount) > 0 ? Number(currentAmount) / Number(targetAmount) * 100 : 0));
  return {
    goalId: row.goal_id,
    clientId: row.client_id,
    accountId: row.account_id,
    goalType: row.goal_type,
    goalName: row.goal_name,
    currentAmount,
    targetAmount,
    progressPercentage,
    targetDate: row.target_date,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInteraction(row) {
  return {
    interactionId: row.interaction_id,
    clientId: row.client_id,
    agentId: row.agent_id,
    type: row.type,
    channel: row.channel,
    goalId: row.goal_id,
    notes: row.notes,
    outcome: row.outcome,
    complaintStatus: row.complaint_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTask(row) {
  return {
    taskId: row.task_id,
    interactionId: row.interaction_id,
    clientId: row.client_id,
    assignedAgentId: row.assigned_agent_id,
    dueDate: row.due_date,
    priority: row.priority,
    status: row.status,
    source: row.source,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isFollowUpRequired(body) {
  return body.outcome === 'Follow-up Required' || body.type === 'Complaint';
}

function defaultDueDate() {
  const date = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function createApp({ database = db, authOptions = {} } = {}) {
  const app = express();
  app.use(cors());
  app.use(requestId());
  app.get('/health', health());
  app.use(express.json());
  app.use(authenticate({
    ...authOptions,
    serviceRoutes: [
      { method: 'POST', path: '/api/tasks' },
      { method: 'POST', path: '/api/interactions/complaint-counts' },
    ],
  }));

  app.post('/api/clients/:clientId/goals', requireRole('Agent', 'Admin'), idempotency(), asyncHandler(async (req, res) => {
    const details = validateGoal(req.body);
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Goal fields are invalid', details);
    const row = await database.withTransaction(async (tx) => {
      const result = await tx.query(
        `INSERT INTO client_goal (client_id, account_id, goal_type, goal_name, target_amount, target_date)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [req.params.clientId, req.body.accountId || null, req.body.goalType, req.body.goalName.trim(), req.body.targetAmount, req.body.targetDate],
      );
      await database.writeAudit(tx, {
        crudAction: 'Create', entityId: result.rows[0].goal_id, afterValue: result.rows[0], agentId: actorId(req),
      });
      return result.rows[0];
    });
    res.status(201).json(mapGoal(row));
  }));

  app.get('/api/clients/:clientId/goals', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    const { page, pageSize, offset } = pagination(req.query);
    const pool = await database.getPool();
    const [rows, count] = await Promise.all([
      pool.query('SELECT * FROM client_goal WHERE client_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3', [req.params.clientId, pageSize, offset]),
      pool.query('SELECT count(*)::int AS total FROM client_goal WHERE client_id = $1', [req.params.clientId]),
    ]);
    await database.writeAudit(pool, { crudAction: 'Read', entityId: req.params.clientId, agentId: actorId(req), afterValue: { resource: 'client_goal' } });
    res.json(pageResult(rows.rows.map(mapGoal), page, pageSize, count.rows[0].total));
  }));

  app.put('/api/goals/:goalId', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    const details = validateGoal(req.body, true);
    if (details.length || (req.body.currentAmount === undefined && req.body.status === undefined)) {
      throw new AppError('VALIDATION_FAILED', 'Only currentAmount or status may be updated', details.length ? details : [{ field: 'body', issue: 'currentAmount or status is required' }]);
    }
    const row = await database.withTransaction(async (tx) => {
      const beforeResult = await tx.query('SELECT * FROM client_goal WHERE goal_id = $1 FOR UPDATE', [req.params.goalId]);
      if (!beforeResult.rows[0]) throw new AppError('NOT_FOUND', 'Goal not found');
      const before = beforeResult.rows[0];
      const currentAmount = req.body.currentAmount === undefined ? before.current_amount : req.body.currentAmount;
      const status = req.body.status === undefined ? before.status : req.body.status;
      const result = await tx.query(
        `UPDATE client_goal SET current_amount = $1, status = $2, updated_at = now()
         WHERE goal_id = $3 RETURNING *`, [currentAmount, status, req.params.goalId],
      );
      await database.auditChanges(tx, {
        entityId: req.params.goalId, agentId: actorId(req), before, after: result.rows[0],
        fields: ['current_amount', 'status'],
      });
      return result.rows[0];
    });
    res.json(mapGoal(row));
  }));

  app.post('/api/clients/:clientId/interactions', requireRole('Agent', 'Admin'), idempotency(), asyncHandler(async (req, res) => {
    const details = validateInteraction(req.body);
    if (req.body.type === 'Goal Discussion' && req.body.goalId === undefined) {
      details.push({ field: 'goalId', issue: 'is required for Goal Discussion interactions' });
    }
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Interaction fields are invalid', details);
    const result = await database.withTransaction(async (tx) => {
      const interactionResult = await tx.query(
        `INSERT INTO interaction (client_id, agent_id, type, channel, goal_id, notes, outcome, complaint_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [req.params.clientId, actorId(req), req.body.type, req.body.channel, req.body.goalId || null, req.body.notes, req.body.outcome, req.body.type === 'Complaint' ? 'Open' : null],
      );
      const interaction = interactionResult.rows[0];
      let task = null;
      if (isFollowUpRequired(req.body)) {
        const taskResult = await tx.query(
          `INSERT INTO task (interaction_id, client_id, assigned_agent_id, due_date, priority, source, notes)
           VALUES ($1, $2, $3, $4, $5, 'Agent', $6) RETURNING *`,
          [interaction.interaction_id, req.params.clientId, actorId(req), req.body.dueDate || defaultDueDate(), req.body.type === 'Complaint' ? 'High' : 'Med', req.body.taskNotes || `Follow up on ${req.body.type.toLowerCase()}`],
        );
        task = taskResult.rows[0];
      }
      await database.writeAudit(tx, { crudAction: 'Create', entityId: interaction.interaction_id, afterValue: interaction, agentId: actorId(req) });
      if (task) await database.writeAudit(tx, { crudAction: 'Create', entityId: task.task_id, afterValue: task, agentId: actorId(req) });
      return { interaction, task };
    });
    res.status(201).json({ interaction: mapInteraction(result.interaction), task: result.task ? mapTask(result.task) : null });
  }));

  app.get('/api/clients/:clientId/interactions', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    const { page, pageSize, offset } = pagination(req.query);
    const pool = await database.getPool();
    const [rows, count] = await Promise.all([
      pool.query('SELECT * FROM interaction WHERE client_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3', [req.params.clientId, pageSize, offset]),
      pool.query('SELECT count(*)::int AS total FROM interaction WHERE client_id = $1', [req.params.clientId]),
    ]);
    await database.writeAudit(pool, { crudAction: 'Read', entityId: req.params.clientId, agentId: actorId(req), afterValue: { resource: 'interaction' } });
    res.json(pageResult(rows.rows.map(mapInteraction), page, pageSize, count.rows[0].total));
  }));

  app.get('/api/interactions/:interactionId', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    const pool = await database.getPool();
    const result = await pool.query('SELECT * FROM interaction WHERE interaction_id = $1', [req.params.interactionId]);
    if (!result.rows[0]) throw new AppError('NOT_FOUND', 'Interaction not found');
    await database.writeAudit(pool, { crudAction: 'Read', entityId: req.params.interactionId, agentId: actorId(req), afterValue: result.rows[0] });
    res.json(mapInteraction(result.rows[0]));
  }));

  app.put('/api/interactions/:interactionId/status', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    if (!['Resolved', 'Follow-up Required', 'Escalated'].includes(req.body.outcome)) {
      throw new AppError('VALIDATION_FAILED', 'Outcome is invalid', [{ field: 'outcome', issue: 'must be Resolved, Follow-up Required or Escalated' }]);
    }
    const row = await database.withTransaction(async (tx) => {
      const beforeResult = await tx.query('SELECT * FROM interaction WHERE interaction_id = $1 FOR UPDATE', [req.params.interactionId]);
      if (!beforeResult.rows[0]) throw new AppError('NOT_FOUND', 'Interaction not found');
      const result = await tx.query('UPDATE interaction SET outcome = $1, updated_at = now() WHERE interaction_id = $2 RETURNING *', [req.body.outcome, req.params.interactionId]);
      await database.auditChanges(tx, { entityId: req.params.interactionId, agentId: actorId(req), before: beforeResult.rows[0], after: result.rows[0], fields: ['outcome'] });
      return result.rows[0];
    });
    res.json(mapInteraction(row));
  }));

  app.put('/api/interactions/:interactionId/complaint-status', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    const row = await database.withTransaction(async (tx) => {
      const currentResult = await tx.query('SELECT * FROM interaction WHERE interaction_id = $1 FOR UPDATE', [req.params.interactionId]);
      const current = currentResult.rows[0];
      if (!current) throw new AppError('NOT_FOUND', 'Interaction not found');
      if (current.type !== 'Complaint') throw new AppError('INVALID_STATE', 'Only Complaint interactions have a complaint status');
      const next = nextComplaintStatus(current.complaint_status);
      if (!next || (req.body.complaintStatus && req.body.complaintStatus !== next)) throw new AppError('INVALID_STATE', 'Complaint status must advance one stage at a time');
      const result = await tx.query('UPDATE interaction SET complaint_status = $1, outcome = CASE WHEN $1 = \'Resolved\' THEN \'Resolved\' ELSE outcome END, updated_at = now() WHERE interaction_id = $2 RETURNING *', [next, req.params.interactionId]);
      await database.auditChanges(tx, { entityId: req.params.interactionId, agentId: actorId(req), before: current, after: result.rows[0], fields: ['complaint_status', 'outcome'] });
      return result.rows[0];
    });
    res.json(mapInteraction(row));
  }));

  app.put('/api/tasks/:taskId/status', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    if (!['In-progress', 'Done'].includes(req.body.status)) throw new AppError('VALIDATION_FAILED', 'Task status must be In-progress or Done', [{ field: 'status', issue: 'invalid value' }]);
    const result = await database.withTransaction(async (tx) => {
      const currentResult = await tx.query('SELECT * FROM task WHERE task_id = $1 FOR UPDATE', [req.params.taskId]);
      const current = currentResult.rows[0];
      if (!current) throw new AppError('NOT_FOUND', 'Task not found');
      const updated = await tx.query('UPDATE task SET status = $1, notes = COALESCE($2, notes), updated_at = now() WHERE task_id = $3 RETURNING *', [req.body.status, req.body.notes || null, req.params.taskId]);
      await database.auditChanges(tx, { entityId: req.params.taskId, agentId: actorId(req), before: current, after: updated.rows[0], fields: ['status', 'notes'] });
      let cascaded = null;
      if (req.body.status === 'Done' && current.interaction_id) {
        const linked = await tx.query('SELECT * FROM interaction WHERE interaction_id = $1 FOR UPDATE', [current.interaction_id]);
        if (linked.rows[0]?.type !== 'Complaint' && linked.rows[0]?.outcome !== 'Resolved') {
          const interaction = await tx.query("UPDATE interaction SET outcome = 'Resolved', updated_at = now() WHERE interaction_id = $1 RETURNING *", [current.interaction_id]);
          await database.auditChanges(tx, { entityId: current.interaction_id, agentId: actorId(req), before: linked.rows[0], after: interaction.rows[0], fields: ['outcome'] });
          cascaded = mapInteraction(interaction.rows[0]);
        }
      }
      return { task: updated.rows[0], cascaded };
    });
    res.json({ task: mapTask(result.task), cascadedInteraction: result.cascaded });
  }));

  app.get('/api/agents/:agentId/tasks', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    if (req.user?.role === 'Agent' && req.params.agentId !== req.user.userId) throw new AppError('NOT_FOUND', 'Tasks not found');
    const { page, pageSize, offset } = pagination(req.query);
    const pool = await database.getPool();
    const [rows, count] = await Promise.all([
      pool.query('SELECT * FROM task WHERE assigned_agent_id = $1 ORDER BY due_date ASC, created_at DESC LIMIT $2 OFFSET $3', [req.params.agentId, pageSize, offset]),
      pool.query('SELECT count(*)::int AS total FROM task WHERE assigned_agent_id = $1', [req.params.agentId]),
    ]);
    res.json(pageResult(rows.rows.map(mapTask), page, pageSize, count.rows[0].total));
  }));

  app.post('/api/tasks', requireService(), idempotency(), asyncHandler(async (req, res) => {
    const details = validateTask(req.body);
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Task fields are invalid', details);
    const row = await database.withTransaction(async (tx) => {
      const result = await tx.query(
        `INSERT INTO task (client_id, assigned_agent_id, due_date, priority, source, notes)
         VALUES ($1, $2, $3, $4, 'System', $5) RETURNING *`,
        [req.body.clientId, req.body.assignedAgentId, req.body.dueDate, req.body.priority, req.body.notes || null],
      );
      await database.writeAudit(tx, { crudAction: 'Create', entityId: result.rows[0].task_id, afterValue: result.rows[0], agentId: actorId(req) });
      return result.rows[0];
    });
    res.status(201).json(mapTask(row));
  }));

  app.post('/api/interactions/complaint-counts', requireService(), asyncHandler(async (req, res) => {
    if (!Array.isArray(req.body.clientIds) || req.body.clientIds.length > 100 || !req.body.since) throw new AppError('VALIDATION_FAILED', 'since and up to 100 clientIds are required');
    const pool = await database.getPool();
    const result = await pool.query(
      `SELECT client_id AS "clientId", count(*)::int AS "complaintCount"
       FROM interaction WHERE type = 'Complaint' AND created_at >= $1 AND client_id = ANY($2::uuid[])
       GROUP BY client_id`, [req.body.since, req.body.clientIds],
    );
    res.json({ items: result.rows });
  }));

  const VALID_INTERACTION_TYPES = new Set(['Call', 'Meeting', 'Email', 'Complaint', 'Goal Discussion']);
  const VALID_OUTCOMES = new Set(['Resolved', 'Follow-up Required', 'Escalated']);
  const VALID_COMPLAINT_STATUSES = new Set(['Open', 'Investigating', 'Resolved', 'Closed']);

  app.get('/api/admin/interactions', requireRole('Admin'), asyncHandler(async (req, res) => {
    const details = [];
    if (req.query.type && !VALID_INTERACTION_TYPES.has(req.query.type)) details.push({ field: 'type', issue: 'invalid value' });
    if (req.query.status && !VALID_OUTCOMES.has(req.query.status)) details.push({ field: 'status', issue: 'invalid value' });
    if (req.query.complaintStatus && !VALID_COMPLAINT_STATUSES.has(req.query.complaintStatus)) details.push({ field: 'complaintStatus', issue: 'invalid value' });
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Invalid filter values', details);

    const { page, pageSize, offset } = pagination(req.query);
    const conditions = [];
    const params = [];

    if (req.query.agentId) {
      params.push(req.query.agentId);
      conditions.push(`agent_id = $${params.length}`);
    }
    if (req.query.type) {
      params.push(req.query.type);
      conditions.push(`type = $${params.length}`);
    }
    if (req.query.status) {
      params.push(req.query.status);
      conditions.push(`outcome = $${params.length}`);
    }
    if (req.query.complaintStatus) {
      params.push(req.query.complaintStatus);
      conditions.push(`complaint_status = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const pool = await database.getPool();
    const [rows, count] = await Promise.all([
      pool.query(
        `SELECT * FROM interaction ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset],
      ),
      pool.query(`SELECT count(*)::int AS total FROM interaction ${where}`, params),
    ]);

    await database.writeAudit(pool, {
      crudAction: 'Read',
      entityId: 'admin-interactions',
      agentId: actorId(req),
      afterValue: { resource: 'interaction', filters: req.query },
    });

    res.json(pageResult(rows.rows.map(mapInteraction), page, pageSize, count.rows[0].total));
  }));

  app.get('/api/clients/:clientId/snapshot', requireRole('Agent', 'Admin'), asyncHandler(createSnapshotHandler(database)));
  app.get('/api/clients/:clientId/case-summary', requireRole('Agent', 'Admin'), asyncHandler(createCaseSummaryHandler(database)));

  app.use(notFoundHandler());
  app.use(errorHandler());
  return app;
}

module.exports = { createApp };
