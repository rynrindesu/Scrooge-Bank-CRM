'use strict';
// Retrying a stuck job: who may, when, and that it goes back through the S3 event.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');
const { createJobs } = require('../../src/jobs');

const JOB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const AGENT = { userId: '11111111-1111-4111-8111-111111111111', role: 'Agent' };
const OTHER = { userId: '22222222-2222-4222-8222-222222222222', role: 'Agent' };
const NOW = Date.parse('2026-11-03T06:00:00.000Z');
const minutesAgo = (minutes) => new Date(NOW - minutes * 60000);
const KEY = `onboarding/${JOB_ID}/document`;

function setup(row = {}, { upload = { ContentType: 'image/png' }, findFails = false, resendFails = false } = {}) {
  const job = { job_id: JOB_ID, status: 'ExtractionPending', updated_at: minutesAgo(30), created_by: AGENT.userId, s3_object_key: KEY, ...row };
  const log = [];
  const tx = {
    async query(sql, params) {
      if (/^SELECT \* FROM onboarding_job/.test(sql)) return { rows: params[0] === JOB_ID ? [{ ...job }] : [] };
      assert.match(sql, /^UPDATE onboarding_job SET status = 'Open', updated_at = now\(\) WHERE job_id = \$1/);
      job.status = 'Open';
      log.push('update');
      return { rows: [] };
    },
  };
  const db = {
    audit: [],
    async withTransaction(fn) {
      const result = await fn(tx);
      log.push('commit');
      return result;
    },
    async writeAudit(_tx, entry) { this.audit.push(entry); },
  };
  const storage = {
    async findUpload(key) {
      assert.equal(key, KEY);
      if (findFails) throw new Error('S3 is down');
      return upload;
    },
    async resendUploadEvent(key, found) {
      assert.deepEqual([key, found], [KEY, upload]);
      log.push('resend');
      if (resendFails) throw new Error('S3 is down');
    },
  };
  return { job, log, db, jobs: createJobs({ storage, db }) };
}

const retry = (jobs, actor = AGENT, id = JOB_ID) => jobs.retryExtraction(actor, id, { now: NOW });
const rejectsWith = (promise, code, message) => assert.rejects(promise, (err) => {
  assert.equal(err.code, code);
  if (message) assert.match(err.message, message);
  return true;
});

for (const status of ['Open', 'ExtractionPending']) {
  test(`a stuck ${status} job goes back to Open and is audited with who retried it`, async () => {
    const { job, db, jobs } = setup({ status });
    assert.deepEqual(await retry(jobs), { status: 'queued' });
    assert.equal(job.status, 'Open');
    assert.deepEqual(db.audit, [{
      crudAction: 'Update', entityId: JOB_ID, attributeName: 'status', beforeValue: status,
      afterValue: { status: 'Open', extractionRetried: true }, agentId: AGENT.userId,
    }]);
  });
}

test('the S3 event is only re-sent after the commit, so a new run sees the job as Open', async () => {
  const { log, jobs } = setup();
  await retry(jobs);
  assert.deepEqual(log, ['update', 'commit', 'resend']);
});

test('a job still inside its normal time cannot be retried, so Textract does not run twice', async () => {
  const { job, log, jobs } = setup({ updated_at: minutesAgo(4) });
  await rejectsWith(retry(jobs), 'INVALID_STATE', /still being read/);
  assert.equal(job.status, 'ExtractionPending');
  assert.equal(log.includes('resend'), false);
});

for (const status of ['ManualReview', 'ExtractionReady', 'Confirmed', 'Discarded']) {
  test(`a ${status} job cannot be retried`, async () => {
    const { job, jobs } = setup({ status });
    await rejectsWith(retry(jobs), 'INVALID_STATE', /already finished/);
    assert.equal(job.status, status);
  });
}

test('a job whose upload never arrived says so and is left as it was', async () => {
  const { job, db, log, jobs } = setup({ status: 'Open' }, { upload: null });
  await rejectsWith(retry(jobs), 'INVALID_STATE', /never finished uploading/);
  assert.equal(job.status, 'Open');
  assert.equal(db.audit.length, 0);
  assert.equal(log.includes('resend'), false);
});

test('if S3 cannot be checked, nothing changes and the agent can try again', async () => {
  const { job, db, jobs } = setup({}, { findFails: true });
  await rejectsWith(retry(jobs), 'DEPENDENCY_UNAVAILABLE');
  assert.equal(job.status, 'ExtractionPending');
  assert.equal(db.audit.length, 0);
});

test('if the event cannot be re-sent, the agent is told without any internal detail', async () => {
  const { jobs } = setup({}, { resendFails: true });
  await rejectsWith(retry(jobs), 'DEPENDENCY_UNAVAILABLE', /could not be restarted/);
});

test('only the agent who started the job can retry it', async () => {
  const { job, jobs } = setup();
  await rejectsWith(retry(jobs, OTHER), 'FORBIDDEN');
  assert.equal(job.status, 'ExtractionPending');
});

test('an unknown job gets NOT_FOUND', async () => {
  const { jobs } = setup();
  await rejectsWith(retry(jobs, AGENT, 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'), 'NOT_FOUND');
});

test('the route returns 202 queued for Agents, and rejects Admins and bad IDs', async (t) => {
  const tokens = {
    agent: { sub: AGENT.userId, username: 'agent1', 'cognito:groups': ['Agent'], client_id: 'web' },
    admin: { sub: OTHER.userId, username: 'admin1', 'cognito:groups': ['Admin'], client_id: 'web' },
  };
  const verifier = { verify: async (token) => tokens[token] };
  const { jobs } = setup();
  const server = createApp({ verifier, checkActive: async () => true, jobs }).listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const post = (id, token) => fetch(`http://127.0.0.1:${server.address().port}/api/onboarding/jobs/${id}/retry-extraction`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });
  const accepted = await post(JOB_ID, 'agent');
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { status: 'queued' });
  assert.equal((await post(JOB_ID, 'admin')).status, 403);
  assert.equal((await post('not-a-uuid', 'agent')).status, 400);
});
