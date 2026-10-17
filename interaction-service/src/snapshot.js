'use strict';

const shared = require('@crm/shared');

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

module.exports = { createSnapshotHandler };
