'use strict';

const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
const shared = require('@crm/shared');

// A request still Queued after this long is treated as lost (the Lambda died without recording a failure).
// Keep it longer than the queue's retries: maxReceiveCount x visibility timeout in infrastructure/case-summary.yaml.
const STALE_QUEUED_MS = 10 * 60 * 1000;
const FAILED_MESSAGE = 'The summary could not be generated. Try again.';
const AUDIT_FAILED_REASON = {
  timeout: 'The summary took too long to generate',
  queue: 'The request could not be queued',
};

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

// Helper function that filters for only the top 5 transactions
function filterRecentTransactions(data, limit = 5) {
  if (!data || !Array.isArray(data.items)) return data;
  const sorted = [...data.items].sort((a, b) => new Date(b.date) - new Date(a.date));
  return { ...data, items: sorted.slice(0, limit) };
}

// parallel is the normal behaviour. sequential is only the baseline for the load-test comparison.
async function settleAll(tasks) {
  if (process.env.SNAPSHOT_FETCH_MODE !== 'sequential') return Promise.allSettled(tasks.map((task) => task()));
  const results = [];
  for (const task of tasks) {
    const [result] = await Promise.allSettled([task()]);
    results.push(result);
  }
  return results;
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

    const [accountsResult, transactionsResult, interactionsResult, goalsResult] = await settleAll([
      () => callService(
        `${process.env.CLIENT_SERVICE_URL}/api/clients/${clientId}/accounts`,
        { timeoutMs: 3000, retries: 1 },
      ),
      () => callService(
        `${process.env.TRANSACTION_SERVICE_URL}/api/clients/${clientId}/transactions?page=1&pageSize=5`,
        { timeoutMs: 3000, retries: 1 },
      ),
      () => pool.query(
        'SELECT * FROM interaction WHERE client_id = $1 ORDER BY created_at DESC LIMIT 10',
        [clientId],
      ),
      () => pool.query(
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
  const withTransaction = deps.withTransaction || shared.withTransaction;
  const auditChanges = deps.auditChanges || shared.auditChanges;
  const isUniqueViolation = deps.isUniqueViolation || shared.isUniqueViolation;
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
         AND ci.status = 'Ready'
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

    const markFailed = (insightId, reason) => withTransaction(async (tx) => {
      const result = await tx.query(
        `UPDATE client_insight
            SET status = 'Failed', failure_reason = $2, updated_at = now()
          WHERE insight_id = $1 AND status = 'Queued'
          RETURNING insight_id`,
        [insightId, reason],
      );
      if (!result.rows[0]) return;
      await auditChanges(tx, {
        entityId: insightId,
        agentId: req.user.userId,
        before: { status: 'Queued' },
        after: { status: 'Failed' },
        fields: ['status'],
      });
    });
    const queued = async () => {
      await auditRead('queued');
      return res.status(202).json({ status: 'queued' });
    };

    // The request to act on: a Queued one if any exists (the unique index allows one, and an old worker can leave it
    // behind a newer Ready row), otherwise the newest. Also whether an interaction has been logged since.
    const { rows: [latest] } = await pool.query(
      `SELECT ci.insight_id, ci.status, ci.created_at,
              EXISTS (SELECT 1 FROM interaction i
                      WHERE i.client_id = $1 AND i.created_at > ci.created_at) AS has_newer_interaction
       FROM client_insight ci
       WHERE ci.client_id = $1
       ORDER BY (ci.status = 'Queued') DESC, ci.created_at DESC
       LIMIT 1`,
      [clientId],
    );

    let status = latest?.status;
    if (status === 'Queued') {
      if (Date.now() - latest.created_at.getTime() < STALE_QUEUED_MS) return queued();
      await markFailed(latest.insight_id, AUDIT_FAILED_REASON.timeout);
      status = 'Failed';
    }
    // A failure is shown until the agent retries, unless a new interaction makes a new summary worthwhile.
    if (status === 'Failed' && req.query.retry !== 'true' && !latest.has_newer_interaction) {
      await auditRead('failed');
      return res.json({ status: 'failed', message: FAILED_MESSAGE });
    }

    let insight;
    try {
      insight = await withTransaction(async (tx) => {
        const result = await tx.query(
          `INSERT INTO client_insight (client_id, status) VALUES ($1, 'Queued') RETURNING *`,
          [clientId],
        );
        await writeAudit(tx, {
          crudAction: 'Create',
          entityId: result.rows[0].insight_id,
          afterValue: { status: 'Queued' },
          agentId: req.user.userId,
        });
        return result.rows[0];
      });
    } catch (err) {
      // Another request queued this client first: there is already a job to wait for.
      if (isUniqueViolation(err)) return queued();
      throw err;
    }

    try {
      await getSQSClient().send(new SendMessageCommand({
        QueueUrl: process.env.CASE_SUMMARY_QUEUE_URL,
        MessageGroupId: clientId,
        // One id per request, so a retry is never dropped as a duplicate of the failed one.
        MessageDeduplicationId: insight.insight_id,
        MessageBody: JSON.stringify({ clientId, insightId: insight.insight_id, requestId: req.id }),
      }));
    } catch (err) {
      await markFailed(insight.insight_id, AUDIT_FAILED_REASON.queue);
      throw err;
    }

    return queued();
  };
}

module.exports = { createSnapshotHandler, createCaseSummaryHandler };
