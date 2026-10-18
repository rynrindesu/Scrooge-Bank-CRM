'use strict';

const { createHash } = require('node:crypto');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
const shared = require('@crm/shared');

function caseSummaryDeduplicationId(clientId, latestInteractionAt) {
  const sourceVersion = latestInteractionAt instanceof Date
    ? latestInteractionAt.toISOString()
    : String(latestInteractionAt || 'no-interactions');

  return createHash('sha256')
    .update(`${clientId}:${sourceVersion}`)
    .digest('hex');
}

// Functions to map snake_case database JSON to camelCase API response object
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

function mapGoal(row) {
  const currentAmount = String(row.current_amount);
  const targetAmount = String(row.target_amount);
  const progressPercentage = Math.min(
    100,
    Math.max(0, Number(targetAmount) > 0 ? (Number(currentAmount) / Number(targetAmount)) * 100 : 0),
  );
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

// Helper function that filters for only the top 10 transactions 
function filterRecentTransactions(data, limit = 10) {
  if (!data || !Array.isArray(data.items)) return data;
  const sorted = [...data.items].sort((a, b) => new Date(b.date) - new Date(a.date));
  return { ...data, items: sorted.slice(0, limit) };
}

function createSnapshotHandler(deps = {}) {
  const callService = deps.callService || shared.callService;
  const getPool = deps.getPool || shared.getPool;
  const writeAudit = deps.writeAudit || shared.writeAudit;
  const AppError = deps.AppError || shared.AppError;

  return async function getClientSnapshot(req, res) {
    const { clientId } = req.params;

    const { data: client } = await callService(
      `${process.env.CLIENT_SERVICE_URL}/api/clients/${clientId}`,
      { timeoutMs: 3000, retries: 1 },
    );

    if (req.user.role === 'Agent' && client.assignedAgentId !== req.user.userId) {
      throw new AppError('FORBIDDEN', 'You are not assigned to this client');
    }

    const pool = await getPool();

    const [accountsResult, transactionsResult, interactionsResult, goalsResult] = await Promise.allSettled([
      callService(
        `${process.env.CLIENT_SERVICE_URL}/api/clients/${clientId}/accounts`,
        { timeoutMs: 3000, retries: 1 },
      ),
      callService(
        `${process.env.TRANSACTION_SERVICE_URL}/api/clients/${clientId}/transactions?page=1&pageSize=10`,
        { timeoutMs: 3000, retries: 1 },
      ),
      pool.query(
        'SELECT * FROM interaction WHERE client_id = $1 ORDER BY created_at DESC LIMIT 10',
        [clientId],
      ),
      pool.query(
        'SELECT * FROM client_goal WHERE client_id = $1 ORDER BY created_at DESC',
        [clientId],
      ),
    ]);

    const unavailable = [];

    const accounts = accountsResult.status === 'fulfilled' ? accountsResult.value.data : null;
    if (accountsResult.status === 'rejected') unavailable.push('accounts');

    const recentTransactions = transactionsResult.status === 'fulfilled'
      ? filterRecentTransactions(transactionsResult.value.data) : null;
    if (transactionsResult.status === 'rejected') unavailable.push('recentTransactions');

    const recentInteractions = interactionsResult.status === 'fulfilled'
      ? interactionsResult.value.rows.map(mapInteraction) : null;
    if (interactionsResult.status === 'rejected') unavailable.push('recentInteractions');

    const goals = goalsResult.status === 'fulfilled'
      ? goalsResult.value.rows.map(mapGoal) : null;
    if (goalsResult.status === 'rejected') unavailable.push('goals');

    await writeAudit(pool, {
      crudAction: 'Read',
      entityId: clientId,
      agentId: req.user?.userId || `service:${req.caller?.clientId || 'unknown'}`,
      afterValue: { resource: 'snapshot' },
    });

    res.json({ client, accounts, recentTransactions, recentInteractions, goals, unavailable });
  };
}

function createCaseSummaryHandler(deps = {}) {
  const callService = deps.callService || shared.callService;
  const getPool = deps.getPool || shared.getPool;
  const writeAudit = deps.writeAudit || shared.writeAudit;
  const AppError = deps.AppError || shared.AppError;
  const getSQSClient = deps.getSQSClient || (() => new SQSClient({ region: process.env.AWS_REGION || 'ap-southeast-1' }));

  return async function getCaseSummary(req, res) {
    const { clientId } = req.params;

    const { data: client } = await callService(
      `${process.env.CLIENT_SERVICE_URL}/api/clients/${clientId}`,
      { timeoutMs: 3000, retries: 1 },
    );

    if (req.user.role === 'Agent' && client.assignedAgentId !== req.user.userId) {
      throw new AppError('FORBIDDEN', 'You are not assigned to this client');
    }

    const pool = await getPool();
    const { rows } = await pool.query(
      `SELECT ci.*
       FROM client_insight ci
       WHERE ci.client_id = $1
         AND ci.generated_at > now() - INTERVAL '24 hours'
         AND NOT EXISTS (
           SELECT 1 FROM interaction i
           WHERE i.client_id = $1
             AND i.created_at > ci.generated_at
         )
       ORDER BY ci.generated_at DESC
       LIMIT 1`,
      [clientId],
    );

    const auditRead = (result) => writeAudit(pool, {
      crudAction: 'Read',
      entityId: clientId,
      agentId: req.user.userId,
      afterValue: { resource: 'case_summary', result },
    });

    if (rows[0]) {
      const row = rows[0];
      await auditRead('cache_hit');
      return res.json({
        insightId: row.insight_id,
        clientId: row.client_id,
        summary: row.summary,
        generatedAt: row.generated_at,
        modelVersion: row.model_version,
      });
    }

    const latestInteractionResult = await pool.query(
      `SELECT max(created_at) AS latest_interaction_at
       FROM interaction
       WHERE client_id = $1`,
      [clientId],
    );
    const latestInteractionAt = latestInteractionResult.rows[0].latest_interaction_at;
    const sourceVersion = latestInteractionAt instanceof Date
      ? latestInteractionAt.toISOString()
      : 'no-interactions';

    const sqs = getSQSClient();
    await sqs.send(new SendMessageCommand({
      QueueUrl: process.env.CASE_SUMMARY_QUEUE_URL,
      MessageGroupId: clientId,
      MessageDeduplicationId: caseSummaryDeduplicationId(clientId, sourceVersion),
      MessageBody: JSON.stringify({ clientId, requestId: req.id, sourceVersion }),
    }));

    await auditRead('queued');
    res.status(202).json({ status: 'queued' });
  };
}

module.exports = { caseSummaryDeduplicationId, createSnapshotHandler, createCaseSummaryHandler };
