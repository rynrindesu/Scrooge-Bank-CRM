'use strict';
/**
 * Builds the SQL that seeds the load-test data. Rows are generated inside Postgres, so 1.5 million
 * transactions never cross the network. Every ID comes from md5() of a fixed string, so re-running
 * a statement changes nothing (ON CONFLICT DO NOTHING) and each schema can be seeded on its own:
 * no statement reads another service's schema.
 *
 * Workload (report brief, Load Testing): 100 agents, 100 clients per agent, 3 accounts per client,
 * 50 transactions per account.
 */
const crypto = require('node:crypto');

const WORKLOAD = Object.freeze({
  agents: 100,
  admins: 5,
  clientsPerAgent: 100,
  accountsPerClient: 3,
  transactionsPerAccount: 50,
});
const AUDIT_AGENT = 'system:load-test-seed';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The same value Postgres gives for md5(text)::uuid. */
function stableId(text) {
  const hex = crypto.createHash('md5').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const clientId = (n) => stableId(`loadtest:client:${n}`);

function agentClientRange(agentNumber, { clientsPerAgent = WORKLOAD.clientsPerAgent } = {}) {
  const last = agentNumber * clientsPerAgent;
  return { first: last - clientsPerAgent + 1, last };
}

function checkRange({ agentId, first, last }) {
  if (!UUID.test(agentId)) throw new Error('agentId must be a UUID');
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) throw new Error('bad client range');
}

/** Wraps an insert so one summary audit row is written with it, only if rows were actually added. */
function withAudit(entityId, summary, insertSql) {
  const after = JSON.stringify({ source: 'load-test-seed', ...summary });
  return `WITH inserted AS (
${insertSql}
RETURNING 1
)
INSERT INTO audit_log (crud_action, entity_id, after_value, agent_id)
SELECT 'Create', '${entityId}', '${after}', '${AUDIT_AGENT}'
WHERE EXISTS (SELECT 1 FROM inserted)`;
}

function clientsSql({ agentId, first, last }) {
  checkRange({ agentId, first, last });
  return withAudit(agentId, { entity: 'client', first, last }, `INSERT INTO clients.client (
  client_id, assigned_agent_id, created_by, full_name, first_name, last_name, identity_type, identity_number,
  date_of_birth, gender, nationality, email, phone_number, address, city, state, country, postal_code,
  employment_status, source_of_income, annual_income_bracket, verification_status)
SELECT md5('loadtest:client:' || n)::uuid, '${agentId}', '${agentId}',
  'Load Test Client ' || n, 'Load', 'Test Client ' || n, 'NRIC', 'T' || lpad(n::text, 7, '0') || 'Z',
  date '1960-01-01' + (n % 15000), (ARRAY['Male','Female','Non-binary','Prefer not to say'])[n % 4 + 1], 'Singaporean',
  'loadtest-client-' || n || '@example.invalid', '+65' || (80000000 + n),
  n || ' Load Test Street', 'Singapore', 'Singapore', 'Singapore', lpad((100000 + n)::text, 6, '0'),
  'Student', 'Family Support', 'Below SGD 30,000', 'Verified'
FROM generate_series(${first}, ${last}) AS n
ON CONFLICT DO NOTHING`);
}

function accountsSql({ agentId, first, last, accountsPerClient = WORKLOAD.accountsPerClient }) {
  checkRange({ agentId, first, last });
  return withAudit(agentId, { entity: 'account', first, last }, `INSERT INTO clients.account (
  account_id, client_id, account_type, currency, branch_id, status, created_by, opened_at, initial_deposit)
SELECT md5('loadtest:account:' || n || ':' || a)::uuid, md5('loadtest:client:' || n)::uuid,
  (ARRAY['Savings','Checking','Business'])[(a - 1) % 3 + 1], 'SGD', 'SG-001', 'Active', '${agentId}',
  now() - interval '400 days', 10000.00
FROM generate_series(${first}, ${last}) AS n, generate_series(1, ${accountsPerClient}) AS a
ON CONFLICT DO NOTHING`);
}

function transactionsSql({ first, last, accountsPerClient = WORKLOAD.accountsPerClient, transactionsPerAccount = WORKLOAD.transactionsPerAccount }) {
  checkRange({ agentId: clientId(first), first, last });
  const count = (last - first + 1) * accountsPerClient * transactionsPerAccount;
  const batchId = stableId(`loadtest:batch:${first}`);
  return `WITH batch AS (
INSERT INTO transactions.ingestion_batch (
  batch_id, source_file, start_time, end_time, status, records_processed, records_accepted, triggered_by)
VALUES ('${batchId}', 'load-test-seed', now(), now(), 'Successful', ${count}, ${count}, 'Admin')
ON CONFLICT DO NOTHING
RETURNING batch_id
), inserted AS (
INSERT INTO transactions.transaction (
  transaction_id, client_id, account_id, transaction_type, amount, date, status, batch_id)
SELECT md5('loadtest:tx:' || n || ':' || a || ':' || t)::uuid, md5('loadtest:client:' || n)::uuid,
  md5('loadtest:account:' || n || ':' || a)::uuid,
  CASE WHEN t % 3 = 0 THEN 'Withdrawal' ELSE 'Deposit' END,
  ((n * 7 + a * 13 + t * 17) % 490 + 10)::numeric(15,2),
  now() - (t * 3 + n % 3) * interval '1 day',
  CASE (n + a + t) % 20 WHEN 0 THEN 'Failed' WHEN 1 THEN 'Pending' ELSE 'Completed' END,
  '${batchId}'
FROM generate_series(${first}, ${last}) AS n, generate_series(1, ${accountsPerClient}) AS a, generate_series(1, ${transactionsPerAccount}) AS t
WHERE EXISTS (SELECT 1 FROM batch)
ON CONFLICT DO NOTHING
RETURNING 1
)
INSERT INTO audit_log (crud_action, entity_id, after_value, agent_id)
SELECT 'Create', '${batchId}', '${JSON.stringify({ source: 'load-test-seed', entity: 'transaction', first, last })}', '${AUDIT_AGENT}'
WHERE EXISTS (SELECT 1 FROM inserted)`;
}

/** Interactions and goals are not in the brief's workload, but an empty snapshot would flatter the results. */
function interactionsSql({ agentId, first, last }) {
  checkRange({ agentId, first, last });
  return withAudit(agentId, { entity: 'interaction', first, last }, `INSERT INTO interactions.interaction (
  interaction_id, client_id, agent_id, type, channel, notes, outcome, complaint_status)
SELECT md5('loadtest:interaction:' || n || ':' || i)::uuid, md5('loadtest:client:' || n)::uuid, '${agentId}',
  CASE WHEN n % 10 = 0 AND i = 1 THEN 'Complaint' ELSE (ARRAY['General Enquiry','Account Servicing','Financial Planning/Product Review'])[i] END,
  (ARRAY['Phone','Email','In-Person'])[i], 'Load test interaction ' || i || ' for client ' || n, 'Resolved',
  CASE WHEN n % 10 = 0 AND i = 1 THEN 'Open' END
FROM generate_series(${first}, ${last}) AS n, generate_series(1, 3) AS i
ON CONFLICT DO NOTHING`);
}

function goalsSql({ agentId, first, last }) {
  checkRange({ agentId, first, last });
  return withAudit(agentId, { entity: 'client_goal', first, last }, `INSERT INTO interactions.client_goal (
  goal_id, client_id, goal_type, goal_name, current_amount, target_amount, target_date)
SELECT md5('loadtest:goal:' || n)::uuid, md5('loadtest:client:' || n)::uuid, 'Other', 'Load test goal',
  (n % 5000)::numeric(15,2), 10000.00, date '2030-01-31'
FROM generate_series(${first}, ${last}) AS n
ON CONFLICT DO NOTHING`);
}

/**
 * users.user row for one Cognito user. userId is the Cognito sub. Active is explicit because
 * get-tokens.js signs in through Cognito directly, so the first-login activation never runs.
 */
function userSql({ userId, username, email, role, number }) {
  if (!UUID.test(userId)) throw new Error('userId must be a UUID');
  if (!/^[a-z0-9.@-]+$/.test(username) || !/^[a-z0-9.@-]+$/.test(email)) throw new Error('unexpected characters in user');
  if (!['Agent', 'Admin'].includes(role)) throw new Error('bad role');
  return withAudit(userId, { entity: 'user', role }, `INSERT INTO "user" (user_id, cognito_username, first_name, last_name, email, role, status, mfa_enabled)
VALUES ('${userId}', '${username}', 'Load Test', '${role} ${Number(number)}', '${email}', '${role}', 'Active', true)
ON CONFLICT DO NOTHING`);
}

module.exports = {
  WORKLOAD, stableId, clientId, agentClientRange,
  clientsSql, accountsSql, transactionsSql, interactionsSql, goalsSql, userSql,
};
