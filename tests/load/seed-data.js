'use strict';
/**
 * Seeds 10,000 clients, 30,000 accounts and 1,500,000 transactions for the agents made by
 * seed-users.js, plus interactions and goals. Each schema is written by its own <schema>_svc user.
 * Safe to re-run: IDs are fixed, so finished rows are skipped.
 *
 * Usage: node tests/load/seed-data.js [--step clients|accounts|interactions|goals|transactions]
 */
const { runSql, inPool, readUsers } = require('./aws-tools');
const {
  WORKLOAD, agentClientRange, clientsSql, accountsSql, transactionsSql, interactionsSql, goalsSql,
} = require('./seed-sql');

const TRANSACTION_CHUNK = 25; // clients per statement, so one statement stays under the Data API's 45-second limit

function agentJobs(build) {
  const users = readUsers();
  const jobs = [];
  for (let n = 1; n <= WORKLOAD.agents; n += 1) {
    const agent = users[`loadtest-agent-${n}`];
    if (!agent?.rowWritten) throw new Error(`loadtest-agent-${n} is not ready. Run seed-users.js first.`);
    jobs.push(build({ agentId: agent.userId, ...agentClientRange(n) }));
  }
  return jobs;
}

function transactionJobs() {
  const total = WORKLOAD.agents * WORKLOAD.clientsPerAgent;
  const jobs = [];
  for (let first = 1; first <= total; first += TRANSACTION_CHUNK) {
    jobs.push(transactionsSql({ first, last: Math.min(first + TRANSACTION_CHUNK - 1, total) }));
  }
  return jobs;
}

const STEPS = {
  clients: { schema: 'clients', jobs: () => agentJobs(clientsSql), analyze: 'ANALYZE clients.client' },
  accounts: { schema: 'clients', jobs: () => agentJobs(accountsSql), analyze: 'ANALYZE clients.account' },
  interactions: { schema: 'interactions', jobs: () => agentJobs(interactionsSql), analyze: 'ANALYZE interactions.interaction' },
  goals: { schema: 'interactions', jobs: () => agentJobs(goalsSql), analyze: 'ANALYZE interactions.client_goal' },
  transactions: { schema: 'transactions', jobs: transactionJobs, analyze: 'ANALYZE transactions.transaction' },
};

async function runStep(name) {
  const { schema, jobs, analyze } = STEPS[name];
  const statements = jobs();
  let done = 0;
  await inPool(statements, 3, async (sql) => {
    await runSql(schema, sql);
    done += 1;
    if (done % 50 === 0 || done === statements.length) process.stdout.write(`${name}: ${done}/${statements.length}\n`);
  });
  await runSql(schema, analyze);
}

async function report() {
  const count = async (schema, table, where = "'load-test'") => (await runSql(
    schema, `SELECT count(*) AS n FROM ${table} WHERE ${where}`, { records: true },
  ))[0].n;
  const counts = {
    clients: await count('clients', 'clients.client', "email LIKE 'loadtest-client-%'"),
    accounts: await count('clients', 'clients.account', "branch_id = 'SG-001' AND client_id IN (SELECT client_id FROM clients.client WHERE email LIKE 'loadtest-client-%')"),
    transactions: await count('transactions', 'transactions.transaction', "batch_id IN (SELECT batch_id FROM transactions.ingestion_batch WHERE source_file = 'load-test-seed')"),
  };
  process.stdout.write(`Seeded: ${JSON.stringify(counts)}\n`);
  const expected = WORKLOAD.agents * WORKLOAD.clientsPerAgent;
  if (Number(counts.clients) < expected
    || Number(counts.accounts) < expected * WORKLOAD.accountsPerClient
    || Number(counts.transactions) < expected * WORKLOAD.accountsPerClient * WORKLOAD.transactionsPerAccount) {
    throw new Error('Fewer rows than the workload requires. Re-run to finish.');
  }
}

async function main() {
  const stepIndex = process.argv.indexOf('--step');
  const steps = stepIndex >= 0 ? [process.argv[stepIndex + 1]] : Object.keys(STEPS);
  for (const step of steps) {
    if (!STEPS[step]) throw new Error(`Unknown step ${step}`);
    await runStep(step);
  }
  await report();
}

main().catch((error) => {
  process.stderr.write(`${error.name}: ${error.message}\n`);
  process.exitCode = 1;
});
