'use strict';

const { BedrockRuntimeClient, InvokeModelCommand } = require('@aws-sdk/client-bedrock-runtime');
const { writeAudit: defaultWriteAudit, auditChanges: defaultAuditChanges } = require('@crm/shared/audit');
const { getPool: defaultGetPool, withTransaction: defaultWithTransaction } = require('@crm/shared/db');
const { callService: defaultCallService } = require('@crm/shared/http-client');

const AUDIT_AGENT = 'system:case-summary';

// Errors a retry cannot fix: the row is marked Failed at once instead of waiting for the retries to run out.
const PERMANENT_ERRORS = new Set(['AccessDeniedException', 'ValidationException', 'ResourceNotFoundException', 'BadResponseError']);
const isPermanent = (err) => PERMANENT_ERRORS.has(err?.name);

function parseSummary(response) {
  let text;
  try {
    text = JSON.parse(Buffer.from(response.body).toString()).output.message.content[0].text;
  } catch {
    // reported below
  }
  if (typeof text !== 'string' || !text.trim()) {
    throw Object.assign(new Error('Unexpected Bedrock response'), { name: 'BadResponseError' });
  }
  return text.trim();
}

function buildPrompt({ client, interactions, goals, transactions }) {
  const interactionLines = interactions.length
    ? interactions.map((i) => {
        const complaint = i.complaint_status ? `, complaint status: ${i.complaint_status}` : '';
        return `- ${i.type} via ${i.channel}: ${i.notes} (outcome: ${i.outcome}${complaint})`;
      }).join('\n')
    : 'None recorded.';

  const goalLines = goals.length
    ? goals.map((g) =>
        `- ${g.goal_name} (${g.goal_type}): ${g.current_amount}/${g.target_amount} by ${g.target_date} — ${g.status}`,
      ).join('\n')
    : 'None recorded.';

  const transactionLines = transactions && transactions.length
    ? transactions.map((t) =>
        `- ${t.transactionType} of ${t.amount} on ${t.date} (${t.status})`,
      ).join('\n')
    : 'None recorded.';

  return `You are a banking CRM assistant. Write a concise professional case summary for the following client based on their recent interactions, transactions and financial goals. Be factual and focus on actionable insights for the assigned agent.

Client name: ${client.fullName || 'Unknown'}

Recent interactions (most recent first):
${interactionLines}

Recent transactions (most recent first):
${transactionLines}

Active financial goals:
${goalLines}

Write a 2-3 paragraph case summary.`;
}

function createProcessSummary({
  getPool = defaultGetPool,
  callService = defaultCallService,
  withTransaction = defaultWithTransaction,
  writeAudit = defaultWriteAudit,
  auditChanges = defaultAuditChanges,
  getBedrockClient = () => new BedrockRuntimeClient({ region: process.env.AWS_REGION || 'ap-southeast-1' }),
} = {}) {
  return async function processSummary({ clientId, insightId }) {
    // Taken before any read, so an interaction logged while Bedrock is working is not covered by this summary.
    const startedAt = new Date();
    const pool = await getPool();

    const [interactionsResult, goalsResult] = await Promise.all([
      pool.query(
        `SELECT type, channel, notes, outcome, complaint_status
         FROM interaction
         WHERE client_id = $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [clientId],
      ),
      pool.query(
        `SELECT goal_name, goal_type, current_amount, target_amount, target_date, status
         FROM client_goal
         WHERE client_id = $1 AND status = 'Active'
         ORDER BY created_at DESC`,
        [clientId],
      ),
    ]);

    // A summary built without the profile or transactions would state that nothing was recorded, so a failure here
    // fails the job and SQS retries it.
    const [clientResult, txResult] = await Promise.all([
      callService(
        `${process.env.CLIENT_SERVICE_URL}/api/clients/${clientId}`,
        { timeoutMs: 3000, retries: 1 },
      ),
      callService(
        `${process.env.TRANSACTION_SERVICE_URL}/api/clients/${clientId}/transactions?page=1&pageSize=10`,
        { timeoutMs: 3000, retries: 1 },
      ),
    ]);
    const client = clientResult.data;
    const transactions = txResult.data?.items ?? [];

    const prompt = buildPrompt({
      client,
      interactions: interactionsResult.rows,
      goals: goalsResult.rows,
      transactions,
    });

    const modelId = process.env.BEDROCK_MODEL_ID || 'amazon.nova-pro-v1:0';
    const bedrock = getBedrockClient();
    const response = await bedrock.send(new InvokeModelCommand({
      modelId,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        messages: [{ role: 'user', content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: 512 },
      }),
    }));

    const summaryText = parseSummary(response);

    await withTransaction(async (tx) => {
      if (!insightId) {
        // A message queued before requests were tracked has no row to update.
        const result = await tx.query(
          `INSERT INTO client_insight (client_id, summary, generated_at, model_version)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [clientId, summaryText, startedAt, modelId],
        );
        await writeAudit(tx, {
          crudAction: 'Create',
          entityId: result.rows[0].insight_id,
          afterValue: result.rows[0],
          agentId: AUDIT_AGENT,
        });
        return;
      }
      const result = await tx.query(
        `UPDATE client_insight
            SET status = 'Ready', summary = $2, model_version = $3, generated_at = $4, updated_at = now()
          WHERE insight_id = $1 AND status = 'Queued'
          RETURNING insight_id`,
        [insightId, summaryText, modelId, startedAt],
      );
      // No row means the request was already marked Failed (timed out), so this result is dropped.
      if (!result.rows[0]) return;
      await auditChanges(tx, {
        entityId: insightId,
        agentId: AUDIT_AGENT,
        before: { status: 'Queued' },
        after: { status: 'Ready' },
        fields: ['status'],
      });
    });
  };
}

function createMarkFailed({
  withTransaction = defaultWithTransaction,
  auditChanges = defaultAuditChanges,
} = {}) {
  return async function markFailed({ insightId, reason }) {
    await withTransaction(async (tx) => {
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
        agentId: AUDIT_AGENT,
        before: { status: 'Queued' },
        after: { status: 'Failed' },
        fields: ['status'],
      });
    });
  };
}

module.exports = {
  createProcessSummary,
  createMarkFailed,
  isPermanent,
  processSummary: createProcessSummary(),
  markFailed: createMarkFailed(),
};
