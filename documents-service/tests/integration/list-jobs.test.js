'use strict';
/**
 * IDT-95 list SQL against real Postgres (team setup SQL + our migration, as
 * documents_svc). Run with: npm run test:integration
 * Each test uses fresh agent IDs, so tests don't see each other's rows.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const shared = require('@crm/shared');
const { createJobs } = require('../../src/jobs');

const jobs = createJobs({ db: shared, storage: {} });
const agent = (userId) => ({ userId, role: 'Agent' });
const admin = { userId: randomUUID(), role: 'Admin' };
const ALL = { statuses: null, agentId: null, page: 1, pageSize: 20 };

/** Inserts a job straight into the table, `minutesAgo` old, in any status. */
async function insertJob(createdBy, status, minutesAgo) {
  const jobId = randomUUID();
  await shared.query(
    `INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, created_by, status, created_at, updated_at,
       discarded_reason, discarded_at, client_id, confirmed_at)
     VALUES ($1::uuid, 'NRIC', 'onboarding/' || $1::text || '/document', $2, $3::text,
       now() - make_interval(mins => $4), now() - make_interval(mins => $4),
       CASE WHEN $3::text = 'Discarded' THEN 'test' END, CASE WHEN $3::text = 'Discarded' THEN now() END,
       CASE WHEN $3::text = 'Confirmed' THEN gen_random_uuid() END, CASE WHEN $3::text = 'Confirmed' THEN now() END)`,
    [jobId, createdBy, status, minutesAgo],
  );
  return jobId;
}

test.after(() => shared.closePool());

test('the dashboard list: only this agent\'s ManualReview/ExtractionReady jobs, oldest first', async () => {
  const me = randomUUID();
  const someoneElse = randomUUID();
  const newest = await insertJob(me, 'ExtractionReady', 1);
  const oldest = await insertJob(me, 'ManualReview', 30);
  await insertJob(me, 'ExtractionPending', 20);
  await insertJob(me, 'Discarded', 25);
  await insertJob(me, 'Confirmed', 26);
  await insertJob(someoneElse, 'ManualReview', 40);

  const result = await jobs.list(agent(me), { ...ALL, statuses: ['ManualReview', 'ExtractionReady'] });
  assert.deepEqual(result.items.map((j) => j.jobId), [oldest, newest]);
  assert.equal(result.totalItems, 2);
  assert.ok(result.items.every((j) => j.createdBy === me));
  assert.equal(result.items[0].status, 'ManualReview');
});

test('paging: pages don\'t overlap, totalItems counts every match, past the end is empty', async () => {
  const me = randomUUID();
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push(await insertJob(me, 'ManualReview', 50 - i));

  const page1 = await jobs.list(agent(me), { ...ALL, pageSize: 2 });
  const page2 = await jobs.list(agent(me), { ...ALL, page: 2, pageSize: 2 });
  const page3 = await jobs.list(agent(me), { ...ALL, page: 3, pageSize: 2 });
  assert.deepEqual([...page1.items, ...page2.items, ...page3.items].map((j) => j.jobId), ids);
  assert.deepEqual([page1.totalItems, page2.totalItems, page3.totalItems], [5, 5, 5]);

  const past = await jobs.list(agent(me), { ...ALL, page: 4, pageSize: 2 });
  assert.deepEqual(past.items, []);
  assert.equal(past.totalItems, 5);
});

test('jobs created in the same instant still page in a stable order (job_id breaks ties)', async () => {
  const me = randomUUID();
  for (let i = 0; i < 4; i += 1) await insertJob(me, 'ManualReview', 10);
  const pages = [];
  for (let page = 1; page <= 4; page += 1) pages.push(...(await jobs.list(agent(me), { ...ALL, page, pageSize: 1 })).items);
  assert.equal(new Set(pages.map((j) => j.jobId)).size, 4);
});

test('an Admin can filter by agentId, or list across agents', async () => {
  const a = randomUUID();
  const b = randomUUID();
  const jobA = await insertJob(a, 'ManualReview', 5);
  const jobB = await insertJob(b, 'ManualReview', 4);

  const onlyA = await jobs.list(admin, { ...ALL, agentId: a });
  assert.deepEqual(onlyA.items.map((j) => j.jobId), [jobA]);

  // Across agents the table holds other tests' rows too, so check ours are in it.
  const everyone = await jobs.list(admin, { ...ALL, statuses: ['ManualReview'], pageSize: 100 });
  const seen = everyone.items.map((j) => j.jobId);
  assert.ok(seen.includes(jobA) && seen.includes(jobB));
  assert.ok(everyone.totalItems >= 2);
});

test('the list query uses the (created_by, status) index', async () => {
  // Small tables make Postgres prefer a sequential scan, so turn that off to
  // check the index is usable for the agent + status filter.
  const plan = await shared.withTransaction(async (tx) => {
    await tx.query('SET LOCAL enable_seqscan = off');
    const { rows } = await tx.query(
      `EXPLAIN SELECT * FROM onboarding_job WHERE created_by = $1 AND status = ANY($2::text[])`,
      [randomUUID(), ['ManualReview', 'ExtractionReady']],
    );
    return rows.map((r) => r['QUERY PLAN']).join('\n');
  });
  assert.match(plan, /onboarding_job_created_by_status/);
});

test('items carry the extracted name only, and each list or job read is audited', async () => {
  const me = randomUUID();
  const named = await insertJob(me, 'ExtractionReady', 5);
  const pending = await insertJob(me, 'ManualReview', 4);
  await shared.query(
    `UPDATE onboarding_job SET extracted_fields = $2, manual_fields = $3 WHERE job_id = $1`,
    [named, JSON.stringify({ fullName: { value: 'TAN AH KOW', confidence: 97.1 }, idNumber: { value: 'S1234567D', confidence: 99 } }),
      JSON.stringify({ email: 'tan@example.test' })],
  );

  const result = await jobs.list(agent(me), { ...ALL, statuses: ['ManualReview', 'ExtractionReady'] });
  assert.deepEqual(result.items.map((j) => [j.jobId, j.clientName]), [[named, 'TAN AH KOW'], [pending, null]]);
  assert.doesNotMatch(JSON.stringify(result), /S1234567D|tan@example\.test/);

  await jobs.get(agent(me), named);
  const { rows } = await shared.query(
    `SELECT crud_action, entity_id, after_value FROM audit_log WHERE agent_id = $1 ORDER BY date_time, log_id`, [me]);
  const listRow = rows.find((r) => r.entity_id === 'onboarding_jobs:list');
  assert.equal(listRow.crud_action, 'Read');
  assert.deepEqual(JSON.parse(listRow.after_value),
    { statuses: ['ManualReview', 'ExtractionReady'], agentId: me, page: 1, pageSize: 20 });
  assert.ok(rows.some((r) => r.crud_action === 'Read' && r.entity_id === named));
});
