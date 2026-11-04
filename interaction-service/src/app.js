'use strict';

const express = require('express');
const db = require('@crm/shared');
const {
  AppError, asyncHandler, authenticate, cors, errorHandler, health,
  idempotency, notFoundHandler, requestId, requireRole, requireService,
  withTransaction, writeAudit, auditChanges, callService,
} = db;
const {
  validateGoal,
  validateInteraction,
  validateTask,
  nextComplaintStatus,
  resumeInvestigationStatus,
} = require('./validation');
const { createSnapshotHandler, createCaseSummaryHandler } = require('./snapshot');

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 100;

function actorId(req) {
  return req.user?.userId || `service:${req.caller?.clientId || 'unknown'}`;
}

function pagingValue(value, field, fallback) {
  if (value === undefined || value === '') return fallback;
  const number = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number)) {
    throw new AppError('VALIDATION_FAILED', 'Paging values are invalid', [{ field, issue: 'must be a whole number' }]);
  }
  return Math.max(1, number);
}

function pagination(query) {
  const page = pagingValue(query.page, 'page', 1);
  const pageSize = Math.min(PAGE_SIZE_MAX, pagingValue(query.pageSize, 'pageSize', PAGE_SIZE_DEFAULT));
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) {
    throw new AppError('VALIDATION_FAILED', 'Paging values are invalid', [{ field: 'page', issue: 'is too large' }]);
  }
  return { page, pageSize, offset };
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
    notes: row.interaction_notes ?? row.notes,
    interactionType: row.interaction_type || null,
    interactionOutcome: row.interaction_outcome || null,
    complaintStatus: row.interaction_complaint_status || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isFollowUpRequired(body) {
  return body.outcome === 'Follow-up Required' || (body.type === 'Complaint' && body.outcome !== 'Resolved');
}

function interactionTaskPriority(body) {
  return body.type === 'Complaint' ? 'High' : body.followUpPriority || 'Med';
}

function interactionTaskNotes(interaction) {
  return interaction.notes.trim().replace(/\s+/g, ' ').slice(0, 100);
}

function initialGoalAmount(body) {
  return body.currentAmount ?? '0.00';
}

function shouldResolveOnTaskCompletion(interaction) {
  if (!interaction) return false;
  if (interaction.type === 'Complaint') return interaction.complaint_status !== 'Closed' || interaction.outcome !== 'Resolved';
  return interaction.outcome !== 'Resolved';
}

async function closeLinkedTasks(tx, database, interactionId, agentId) {
  const openTasks = await tx.query("SELECT * FROM task WHERE interaction_id = $1 AND status <> 'Done' FOR UPDATE", [interactionId]);
  for (const before of openTasks.rows) {
    const result = await tx.query("UPDATE task SET status = 'Done', updated_at = now() WHERE task_id = $1 RETURNING *", [before.task_id]);
    await database.auditChanges(tx, { entityId: before.task_id, agentId, before, after: result.rows[0], fields: ['status'] });
  }
}

async function verifyClientAssignment(req, clientId, lookupClient) {
  if (req.user?.role !== 'Agent') return;
  const baseUrl = process.env.CLIENT_SERVICE_URL;
  if (!baseUrl) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Client access could not be verified');
  const { data: client } = await lookupClient(
    `${baseUrl.replace(/\/+$/, '')}/api/clients/${encodeURIComponent(clientId)}`,
    { timeoutMs: 3000, retries: 1 },
  );
  if (client?.assignedAgentId !== req.user.userId) {
    throw new AppError('FORBIDDEN', 'This client is not assigned to you');
  }
}

function createApp({
  database = db,
  authOptions = {},
  authenticateMiddleware,
  idempotencyMiddleware,
  lookupClient = callService,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(requestId());
  app.get('/health', health());
  app.use(express.json());
  app.use(authenticateMiddleware || authenticate({
    ...authOptions,
    serviceRoutes: [
      { method: 'POST', path: '/api/tasks' },
      { method: 'POST', path: '/api/interactions/complaint-counts' },
    ],
  }));

  const requireClientAssignment = asyncHandler(async (req, res, next) => {
    await verifyClientAssignment(req, req.params.clientId, lookupClient);
    next();
  });
  const requireIdempotency = idempotencyMiddleware || idempotency();

  app.post('/api/clients/:clientId/goals', requireRole('Agent', 'Admin'), requireClientAssignment, requireIdempotency, asyncHandler(async (req, res) => {
    const details = validateGoal(req.body);
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Goal fields are invalid', details);
    const row = await database.withTransaction(async (tx) => {
      const result = await tx.query(
        `INSERT INTO client_goal (client_id, account_id, goal_type, goal_name, current_amount, target_amount, target_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [req.params.clientId, req.body.accountId || null, req.body.goalType, req.body.goalName.trim(), initialGoalAmount(req.body), req.body.targetAmount, req.body.targetDate],
      );
      await database.writeAudit(tx, {
        crudAction: 'Create', entityId: result.rows[0].goal_id, afterValue: result.rows[0], agentId: actorId(req),
      });
      return result.rows[0];
    });
    res.status(201).json(mapGoal(row));
  }));

  app.get('/api/clients/:clientId/goals', requireRole('Agent', 'Admin'), requireClientAssignment, asyncHandler(async (req, res) => {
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

  app.post('/api/clients/:clientId/interactions', requireRole('Agent', 'Admin'), requireClientAssignment, requireIdempotency, asyncHandler(async (req, res) => {
    const details = validateInteraction(req.body);
    if (req.body.type === 'Goal Discussion' && !req.body.goalId) {
      details.push({ field: 'goalId', issue: 'is required for Goal Discussion interactions' });
    }
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Interaction fields are invalid', details);
    const result = await database.withTransaction(async (tx) => {
      if (req.body.type === 'Goal Discussion') {
        const goal = await tx.query('SELECT goal_id FROM client_goal WHERE goal_id = $1 AND client_id = $2', [req.body.goalId, req.params.clientId]);
        if (!goal.rows[0]) throw new AppError('NOT_FOUND', 'Goal not found for this client');
      }
      const interactionResult = await tx.query(
        `INSERT INTO interaction (client_id, agent_id, type, channel, goal_id, notes, outcome, complaint_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [req.params.clientId, actorId(req), req.body.type, req.body.channel, req.body.goalId || null, req.body.notes, req.body.outcome, req.body.type === 'Complaint' ? (req.body.outcome === 'Resolved' ? 'Closed' : 'Open') : null],
      );
      const interaction = interactionResult.rows[0];
      let task = null;
      if (isFollowUpRequired(req.body)) {
        const taskResult = await tx.query(
          `INSERT INTO task (interaction_id, client_id, assigned_agent_id, due_date, priority, source, notes)
           VALUES ($1, $2, $3, $4, $5, 'Agent', $6) RETURNING *`,
          [interaction.interaction_id, req.params.clientId, actorId(req), req.body.followUpDueDate, interactionTaskPriority(req.body), interactionTaskNotes(interaction)],
        );
        task = taskResult.rows[0];
      }
      await database.writeAudit(tx, { crudAction: 'Create', entityId: interaction.interaction_id, afterValue: interaction, agentId: actorId(req) });
      if (task) await database.writeAudit(tx, { crudAction: 'Create', entityId: task.task_id, afterValue: task, agentId: actorId(req) });
      return { interaction, task };
    });
    res.status(201).json({ interaction: mapInteraction(result.interaction), task: result.task ? mapTask(result.task) : null });
  }));

  app.get('/api/clients/:clientId/interactions', requireRole('Agent', 'Admin'), requireClientAssignment, asyncHandler(async (req, res) => {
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

  app.put('/api/clients/:clientId/interactions/:interactionId/complaint-status', requireRole('Agent', 'Admin'), requireClientAssignment, asyncHandler(async (req, res) => {
    const row = await database.withTransaction(async (tx) => {
      const currentResult = await tx.query('SELECT * FROM interaction WHERE interaction_id = $1 FOR UPDATE', [req.params.interactionId]);
      const current = currentResult.rows[0];
      if (!current) throw new AppError('NOT_FOUND', 'Interaction not found');
      if (current.client_id !== req.params.clientId) throw new AppError('NOT_FOUND', 'Interaction not found');
      if (current.type !== 'Complaint') throw new AppError('INVALID_STATE', 'Only Complaint interactions have a complaint status');
      const requested = req.body.complaintStatus;
      const resumeStatus = resumeInvestigationStatus(current.complaint_status);
      const resuming = requested === resumeStatus;
      const next = resuming ? resumeStatus : nextComplaintStatus(current.complaint_status);
      if (!next || (requested !== undefined && requested !== next)) throw new AppError('INVALID_STATE', 'Complaint status must advance one stage, or resume investigation from Resolved');
      const result = await tx.query('UPDATE interaction SET complaint_status = $1, outcome = CASE WHEN $1 IN (\'Resolved\', \'Closed\') THEN \'Resolved\' WHEN $2 THEN \'Follow-up Required\' ELSE outcome END, updated_at = now() WHERE interaction_id = $3 RETURNING *', [next, resuming, req.params.interactionId]);
      await database.auditChanges(tx, { entityId: req.params.interactionId, agentId: actorId(req), before: current, after: result.rows[0], fields: ['complaint_status', 'outcome'] });
      if (next === 'Closed') await closeLinkedTasks(tx, database, req.params.interactionId, actorId(req));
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
      if (req.user?.role === 'Agent' && current.assigned_agent_id !== req.user.userId) throw new AppError('NOT_FOUND', 'Task not found');
      const updated = await tx.query('UPDATE task SET status = $1, notes = COALESCE($2, notes), updated_at = now() WHERE task_id = $3 RETURNING *', [req.body.status, req.body.notes || null, req.params.taskId]);
      await database.auditChanges(tx, { entityId: req.params.taskId, agentId: actorId(req), before: current, after: updated.rows[0], fields: ['status', 'notes'] });
      let cascaded = null;
      if (req.body.status === 'Done' && current.interaction_id) {
        const linked = await tx.query('SELECT * FROM interaction WHERE interaction_id = $1 FOR UPDATE', [current.interaction_id]);
        if (shouldResolveOnTaskCompletion(linked.rows[0])) {
          const complaint = linked.rows[0].type === 'Complaint';
          const interaction = await tx.query("UPDATE interaction SET complaint_status = CASE WHEN $1 THEN 'Closed' ELSE complaint_status END, outcome = 'Resolved', updated_at = now() WHERE interaction_id = $2 RETURNING *", [complaint, current.interaction_id]);
          await database.auditChanges(tx, { entityId: current.interaction_id, agentId: actorId(req), before: linked.rows[0], after: interaction.rows[0], fields: complaint ? ['complaint_status', 'outcome'] : ['outcome'] });
          cascaded = mapInteraction(interaction.rows[0]);
          if (complaint) await closeLinkedTasks(tx, database, current.interaction_id, actorId(req));
        }
      }
      return { task: updated.rows[0], cascaded };
    });
    res.json({ task: mapTask(result.task), cascadedInteraction: result.cascaded });
  }));

  app.get('/api/clients/:clientId/tasks', requireRole('Agent', 'Admin'), requireClientAssignment, asyncHandler(async (req, res) => {
    const { page, pageSize, offset } = pagination(req.query);
    const pool = await database.getPool();
    const agentOnly = req.user?.role === 'Agent';
    const where = agentOnly ? 'client_id = $1 AND assigned_agent_id = $2' : 'client_id = $1';
    const params = agentOnly ? [req.params.clientId, actorId(req), pageSize, offset] : [req.params.clientId, pageSize, offset];
    const limitOffset = agentOnly ? '$3 OFFSET $4' : '$2 OFFSET $3';
    const [rows, count] = await Promise.all([
            pool.query(`SELECT t.*, i.type AS interaction_type, i.outcome AS interaction_outcome,
              i.notes AS interaction_notes,
             i.complaint_status AS interaction_complaint_status
          FROM task t LEFT JOIN interaction i ON i.interaction_id = t.interaction_id
          WHERE ${agentOnly ? 't.client_id = $1 AND t.assigned_agent_id = $2' : 't.client_id = $1'}
          ORDER BY t.due_date ASC, t.created_at DESC LIMIT ${limitOffset}`, params),
      pool.query(`SELECT count(*)::int AS total FROM task WHERE ${where}`, params.slice(0, agentOnly ? 2 : 1)),
    ]);
    await database.writeAudit(pool, { crudAction: 'Read', entityId: req.params.clientId, agentId: actorId(req), afterValue: { resource: 'task' } });
    res.json(pageResult(rows.rows.map(mapTask), page, pageSize, count.rows[0].total));
  }));

  app.post('/api/clients/:clientId/tasks', requireRole('Agent'), requireClientAssignment, requireIdempotency, asyncHandler(async (req, res) => {
    const input = { ...req.body, clientId: req.params.clientId, assignedAgentId: actorId(req) };
    const details = validateTask(input);
    if (typeof input.notes !== 'undefined' && typeof input.notes !== 'string') details.push({ field: 'notes', issue: 'must be text' });
    if (details.length) throw new AppError('VALIDATION_FAILED', 'Task fields are invalid', details);
    const row = await database.withTransaction(async (tx) => {
      const result = await tx.query(
        `INSERT INTO task (client_id, assigned_agent_id, due_date, priority, source, notes)
         VALUES ($1, $2, $3, $4, 'Agent', $5) RETURNING *`,
        [input.clientId, input.assignedAgentId, input.dueDate, input.priority, input.notes?.trim() || null],
      );
      await database.writeAudit(tx, { crudAction: 'Create', entityId: result.rows[0].task_id, afterValue: result.rows[0], agentId: actorId(req) });
      return result.rows[0];
    });
    res.status(201).json(mapTask(row));
  }));

  app.get('/api/agents/:agentId/tasks', requireRole('Agent', 'Admin'), asyncHandler(async (req, res) => {
    if (req.user?.role === 'Agent' && req.params.agentId !== req.user.userId) throw new AppError('NOT_FOUND', 'Tasks not found');
    const { page, pageSize, offset } = pagination(req.query);
    const pool = await database.getPool();
    const [rows, count] = await Promise.all([
      pool.query(`SELECT t.*, i.type AS interaction_type, i.outcome AS interaction_outcome,
        i.notes AS interaction_notes, i.complaint_status AS interaction_complaint_status
        FROM task t LEFT JOIN interaction i ON i.interaction_id = t.interaction_id
        WHERE t.assigned_agent_id = $1
        ORDER BY t.due_date ASC, t.created_at DESC LIMIT $2 OFFSET $3`, [req.params.agentId, pageSize, offset]),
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

  const VALID_INTERACTION_TYPES = new Set(['Complaint', 'Goal Discussion', 'Account Servicing', 'Financial Planning/Product Review', 'General Enquiry']);
  const VALID_OUTCOMES = new Set(['Resolved', 'Follow-up Required', 'Escalated']);
  const VALID_COMPLAINT_STATUSES = new Set(['Open', 'Investigating', 'Resolved', 'Closed']);

  app.get('/api/admin/interactions/audit-logs', requireRole('Admin'), db.listAuditLogs({ getPool: () => database.getPool() }));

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

module.exports = { createApp, initialGoalAmount, interactionTaskNotes, interactionTaskPriority, isFollowUpRequired, shouldResolveOnTaskCompletion };
