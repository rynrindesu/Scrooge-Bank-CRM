'use strict';
/**
 * IDT-96/97 confirm and discard SQL against real Postgres (team setup SQL + our
 * migration, as documents_svc). client-service is faked; its side of Path 2 is
 * covered by client-service's own tests. Run with: npm run test:integration
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const shared = require('@crm/shared');
const { createJobs } = require('../../src/jobs');
const { confirmKey } = require('../../src/draft');

const extracted = { fullName: { value: 'TAN WEI MING', confidence: 99 }, idNumber: { value: 'S1234567D', confidence: 98 } };

/** Inserts a job straight into the table, in any status. */
async function insertJob(createdBy, status) {
  const jobId = randomUUID();
  await shared.query(
    `INSERT INTO onboarding_job (job_id, doc_type, s3_object_key, created_by, status, manual_fields,
       extracted_fields, overall_confidence)
     VALUES ($1::uuid, 'NRIC', 'onboarding/' || $1::text || '/document', $2, $3, $4, $5, 97.5)`,
    [jobId, createdBy, status, JSON.stringify({ email: 'tan@example.test' }), JSON.stringify(extracted)],
  );
  return jobId;
}

// Rows from one transaction share date_time and log_id is a random UUID, so
// there is no stored order: sort by attribute name to compare.
async function auditFor(jobId) {
  const { rows } = await shared.query(
    `SELECT crud_action, attribute_name, before_value, after_value, agent_id FROM audit_log
     WHERE entity_id = $1 ORDER BY attribute_name`,
    [jobId],
  );
  return rows;
}

async function jobRow(jobId) {
  return (await shared.query('SELECT * FROM onboarding_job WHERE job_id = $1', [jobId])).rows[0];
}

test.after(() => shared.closePool());

test('confirm stores the clientId and confirmedAt, with the audit rows in the same transaction', async () => {
  const me = randomUUID();
  const jobId = await insertJob(me, 'ManualReview');
  const clientId = randomUUID();
  const calls = [];
  const jobs = createJobs({
    db: shared, storage: {}, clientServiceUrl: () => 'http://client.test',
    callService: async (url, options) => { calls.push(options); return { status: 201, data: { clientId } }; },
  });

  const job = await jobs.confirm({ userId: me, role: 'Agent' }, jobId,
    { fields: { fullName: 'TAN WEI MING', identityNumber: 'S1234567D', email: 'fixed@example.test' } });
  assert.equal(job.status, 'Confirmed');
  assert.equal(job.clientId, clientId);
  assert.equal(calls[0].idempotencyKey, confirmKey(jobId));
  assert.equal(calls[0].body.confidenceScore, 97.5);

  const row = await jobRow(jobId);
  assert.equal(row.status, 'Confirmed');
  assert.ok(row.confirmed_at);
  const audit = await auditFor(jobId);
  assert.deepEqual(audit.map((a) => a.attribute_name), ['confirmation', 'email', 'status']);
  assert.ok(audit.every((a) => a.crud_action === 'Update' && a.agent_id === me));
  assert.equal(JSON.parse(audit[0].after_value).clientId, clientId);
  assert.equal(audit[1].after_value, 'f***@example.test');

  // Terminal: neither a second confirm nor a discard changes it.
  await assert.rejects(jobs.confirm({ userId: me, role: 'Agent' }, jobId, { fields: {} }), { code: 'INVALID_STATE' });
  await assert.rejects(jobs.discard({ userId: me, role: 'Agent' }, jobId, { reason: 'late' }), { code: 'INVALID_STATE' });
});

test('a rejected confirm commits only the rejection audit row', async () => {
  const me = randomUUID();
  const jobId = await insertJob(me, 'ExtractionReady');
  const jobs = createJobs({
    db: shared, storage: {}, clientServiceUrl: () => 'http://client.test',
    callService: async () => { throw new shared.AppError('DUPLICATE', 'A client already uses this email address or phone number.'); },
  });
  await assert.rejects(jobs.confirm({ userId: me, role: 'Agent' }, jobId, { fields: {} }), { code: 'DUPLICATE' });
  const row = await jobRow(jobId);
  assert.equal(row.status, 'ExtractionReady');
  assert.equal(row.client_id, null);
  const audit = await auditFor(jobId);
  assert.equal(audit.length, 1);
  assert.equal(JSON.parse(audit[0].after_value).outcome, 'Rejected');
});

test('discard sets the reason and discardedAt, satisfying the table CHECKs', async () => {
  const me = randomUUID();
  const jobId = await insertJob(me, 'Open');
  const jobs = createJobs({ db: shared, storage: {} });
  const job = await jobs.discard({ userId: me, role: 'Agent' }, jobId, { reason: 'Wrong document' });
  assert.equal(job.status, 'Discarded');
  const row = await jobRow(jobId);
  assert.equal(row.discarded_reason, 'Wrong document');
  assert.ok(row.discarded_at);
  assert.equal(row.confirmed_at, null);
  const audit = await auditFor(jobId);
  assert.equal(audit[0].before_value, 'Open');
  assert.equal(JSON.parse(audit[0].after_value).discardedReason, 'Wrong document');
});
