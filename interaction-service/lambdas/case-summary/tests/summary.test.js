'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProcessSummary } = require('../src/summary');

const CLIENT_ID = 'c0000000-0000-4000-8000-000000000001'; // Alice — from seed.sql

const INSIGHT_ROW = {
  insight_id:    'd0000000-0000-4000-8000-000000000001', // matches seed.sql
  client_id:     CLIENT_ID,
  summary:       'Generated summary text.',
  generated_at:  new Date(),
  model_version: 'amazon.nova-pro-v1:0',
};

const BEDROCK_RESPONSE = {
  body: Buffer.from(JSON.stringify({
    output: { message: { content: [{ text: 'Generated summary text.' }] } },
  })),
};

// First 10 of Alice's transactions from snapshot-mock.md (pageSize=10 request)
const SAMPLE_TRANSACTIONS = [
  { transactionId: 't0000000-0000-4000-8000-000000000001', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '5000.00',  date: '2026-09-10T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000002', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '1200.00',  date: '2026-09-11T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000003', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '800.00',   date: '2026-09-12T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000004', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '500.00',   date: '2026-09-13T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000005', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '3000.00',  date: '2026-09-14T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000006', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '2000.00',  date: '2026-09-15T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000007', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '1500.00',  date: '2026-09-16T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000008', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '750.00',   date: '2026-09-17T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000009', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Deposit',    amount: '2200.00',  date: '2026-09-18T00:00:00.000Z', status: 'Completed' },
  { transactionId: 't0000000-0000-4000-8000-000000000010', clientId: CLIENT_ID, accountId: 'ac000000-0000-4000-8000-000000000001', transactionType: 'Withdrawal', amount: '300.00',   date: '2026-09-20T00:00:00.000Z', status: 'Completed' },
];

function makePool({ interactions = [], goals = [] } = {}) {
  return async () => ({
    query: async (sql) => {
      if (sql.includes('FROM interaction')) return { rows: interactions };
      if (sql.includes('FROM client_goal'))  return { rows: goals };
      return { rows: [] };
    },
  });
}

function makeBedrockClient(response = BEDROCK_RESPONSE) {
  const calls = [];
  return {
    getBedrockClient: () => ({ send: async (cmd) => { calls.push(cmd.input); return response; } }),
    calls,
  };
}

function makeTx(insertRow = INSIGHT_ROW) {
  const audits = [];
  return {
    withTransaction: async (fn) => fn({
      query: async () => ({ rows: [insertRow] }),
    }),
    writeAudit: async (_, audit) => { audits.push(audit); },
    audits,
  };
}

const ALICE_CLIENT = { clientId: CLIENT_ID, fullName: 'Alice Ang', dateOfBirth: '1990-05-15', nationality: 'Singaporean', nricPassport: 'S0000001A', email: 'alice.ang@example.com', phone: '+65 9111 2222', address: '123 Orchard Road #05-01, Singapore 238858', assignedAgentId: 'a0000000-0000-4000-8000-000000000001', status: 'Active', createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-01-10T08:00:00.000Z' };

function makeCallService({ client = ALICE_CLIENT, transactions = SAMPLE_TRANSACTIONS } = {}) {
  return async (url) => {
    if (url.includes('/transactions')) return { data: { items: transactions } };
    return { data: client };
  };
}

test('inserts a client_insight row and writes an audit entry', async () => {
  const { getBedrockClient } = makeBedrockClient();
  const { withTransaction, writeAudit, audits } = makeTx();
  const processSummary = createProcessSummary({
    getPool: makePool(),
    callService: makeCallService(),
    getBedrockClient,
    withTransaction,
    writeAudit,
  });

  await processSummary({ clientId: CLIENT_ID });

  assert.equal(audits.length, 1);
  assert.equal(audits[0].crudAction, 'Create');
  assert.equal(audits[0].entityId, INSIGHT_ROW.insight_id);
  assert.equal(audits[0].agentId, 'system:case-summary');
});

test('passes interactions, goals and transactions to Bedrock as part of the prompt', async () => {
  const { getBedrockClient, calls } = makeBedrockClient();
  const { withTransaction, writeAudit } = makeTx();
  const processSummary = createProcessSummary({
    getPool: makePool({
      interactions: [
        { type: 'Complaint',       channel: 'Phone',     notes: 'Client complained about a failed withdrawal transaction.', outcome: 'Escalated',          complaint_status: 'Investigating' },
        { type: 'Goal Discussion', channel: 'Chat',      notes: 'Reviewed HDB savings progress. Client is on track for target date.', outcome: 'Resolved', complaint_status: null },
        { type: 'Meeting',         channel: 'In-person', notes: 'Annual review conducted. Action items identified, follow-up needed.', outcome: 'Follow-up Required', complaint_status: null },
        { type: 'Call',            channel: 'Phone',     notes: 'Discussed property goal progress and reviewed savings plan.', outcome: 'Resolved',     complaint_status: null },
      ],
      goals: [
        { goal_name: 'Buy HDB Flat',    goal_type: 'Property',   current_amount: '45000.00',  target_amount: '200000.00', target_date: '2030-12-31', status: 'Active' },
        { goal_name: 'Retirement Fund', goal_type: 'Retirement', current_amount: '120000.00', target_amount: '500000.00', target_date: '2040-05-15', status: 'Active' },
      ],
    }),
    callService: makeCallService({ transactions: SAMPLE_TRANSACTIONS }),
    getBedrockClient,
    withTransaction,
    writeAudit,
  });

  await processSummary({ clientId: CLIENT_ID });

  const body = JSON.parse(calls[0].body);
  const prompt = body.messages[0].content[0].text;
  assert.ok(prompt.includes('Complaint'), 'prompt must include interaction type');
  assert.ok(prompt.includes('Buy HDB Flat'), 'prompt must include goal name');
  assert.ok(prompt.includes('Alice Ang'), 'prompt must include client name');
  assert.ok(prompt.includes('Deposit'), 'prompt must include transaction type');
  assert.ok(prompt.includes('5000.00'), 'prompt must include transaction amount');
});

test('stores the model version from BEDROCK_MODEL_ID env var', async () => {
  process.env.BEDROCK_MODEL_ID = 'amazon.nova-pro-v1:0';
  try {
    const { getBedrockClient } = makeBedrockClient();
    const inserts = [];
    const processSummary = createProcessSummary({
      getPool: makePool(),
      callService: makeCallService(),
      getBedrockClient,
      withTransaction: async (fn) => fn({ query: async (_, params) => { inserts.push(params); return { rows: [INSIGHT_ROW] }; } }),
      writeAudit: async () => {},
    });

    await processSummary({ clientId: CLIENT_ID });

    assert.equal(inserts[0][2], 'amazon.nova-pro-v1:0');
  } finally {
    delete process.env.BEDROCK_MODEL_ID;
  }
});

test('still generates summary when client-service or transaction-service is unreachable', async () => {
  const { getBedrockClient, calls } = makeBedrockClient();
  const { withTransaction, writeAudit, audits } = makeTx();
  const processSummary = createProcessSummary({
    getPool: makePool(),
    callService: async () => { throw new Error('connection refused'); },
    getBedrockClient,
    withTransaction,
    writeAudit,
  });

  await processSummary({ clientId: CLIENT_ID });

  assert.equal(calls.length, 1, 'Bedrock must still be called');
  assert.equal(audits.length, 1, 'insight row must still be written');

  const body = JSON.parse(calls[0].body);
  const prompt = body.messages[0].content[0].text;
  assert.ok(prompt.includes('Unknown'), 'prompt must degrade gracefully for client name');
  assert.ok(prompt.includes('None recorded.'), 'prompt must degrade gracefully for transactions');
});

test('throws when Bedrock call fails so SQS retries', async () => {
  const { withTransaction, writeAudit, audits } = makeTx();
  const processSummary = createProcessSummary({
    getPool: makePool(),
    callService: makeCallService(),
    getBedrockClient: () => ({ send: async () => { throw new Error('throttled'); } }),
    withTransaction,
    writeAudit,
  });

  await assert.rejects(processSummary({ clientId: CLIENT_ID }));
  assert.equal(audits.length, 0, 'nothing must be written when Bedrock fails');
});

test('throws when the DB write fails so SQS retries', async () => {
  const { getBedrockClient } = makeBedrockClient();
  const processSummary = createProcessSummary({
    getPool: makePool(),
    callService: makeCallService(),
    getBedrockClient,
    withTransaction: async () => { throw new Error('db error'); },
    writeAudit: async () => {},
  });

  await assert.rejects(processSummary({ clientId: CLIENT_ID }));
});

test('includes transaction type and amount in the Bedrock prompt', async () => {
  const { getBedrockClient, calls } = makeBedrockClient();
  const { withTransaction, writeAudit } = makeTx();
  const processSummary = createProcessSummary({
    getPool: makePool(),
    callService: makeCallService({ transactions: SAMPLE_TRANSACTIONS }),
    getBedrockClient,
    withTransaction,
    writeAudit,
  });

  await processSummary({ clientId: CLIENT_ID });

  const body = JSON.parse(calls[0].body);
  const prompt = body.messages[0].content[0].text;
  assert.ok(prompt.includes('Deposit'), 'prompt must include transaction type');
  assert.ok(prompt.includes('5000.00'), 'prompt must include transaction amount');
  assert.ok(prompt.includes('2026-09-10'), 'prompt must include transaction date');
});
