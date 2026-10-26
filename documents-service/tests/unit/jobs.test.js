'use strict';
// IDT-92: start an onboarding job (POST) and read it back (GET).
// The database and S3 are faked; tests/integration covers the real ones.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../../src/app');
const { createJobs } = require('../../src/jobs');

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const tokens = {
  agent: { sub: AGENT_ID, username: 'agent1', 'cognito:groups': ['Agent'], client_id: 'web' },
  other: { sub: OTHER_AGENT_ID, username: 'agent2', 'cognito:groups': ['Agent'], client_id: 'web' },
  admin: { sub: ADMIN_ID, username: 'admin1', 'cognito:groups': ['Admin'], client_id: 'web' },
};
const verifier = {
  verify: async (token) => {
    if (!tokens[token]) throw new Error('bad signature');
    return tokens[token];
  },
};

/** In-memory stand-in for the onboarding_job table and audit_log. */
function fakeDb() {
  const state = { jobs: new Map(), audit: [], transactions: 0 };
  const db = {
    state,
    async withTransaction(fn) {
      state.transactions += 1;
      const pending = { jobs: [], audit: [] };
      const tx = {
        async query(sql, params) {
          if (/^SELECT \* FROM onboarding_job WHERE job_id = \$1/.test(sql)) {
            const row = state.jobs.get(params[0]);
            return { rows: row ? [row] : [] };
          }
          assert.match(sql, /^INSERT INTO onboarding_job/);
          const [jobId, docType, key, backKey, manualFields, createdBy] = params;
          const now = new Date();
          const row = {
            job_id: jobId, doc_type: docType, s3_object_key: key, back_object_key: backKey, manual_fields: JSON.parse(manualFields),
            extracted_fields: null, overall_confidence: null, status: 'Open', extraction_error: null,
            discarded_reason: null, client_id: null, created_by: createdBy, created_at: now, updated_at: now,
            confirmed_at: null, discarded_at: null,
          };
          pending.jobs.push(row);
          return { rows: [row] };
        },
      };
      db.writeAudit = async (auditTx, entry) => {
        assert.equal(auditTx, tx, 'audit must use the same transaction');
        pending.audit.push(entry);
      };
      const result = await fn(tx);
      for (const row of pending.jobs) state.jobs.set(row.job_id, row);
      state.audit.push(...pending.audit);
      return result;
    },
    query: async () => assert.fail('queries run inside a transaction'),
    writeAudit: async () => assert.fail('writeAudit outside a transaction'),
  };
  return db;
}

function fakeStorage({ fail = false } = {}) {
  return {
    signed: [],
    async presignUpload(key) {
      if (fail) throw new Error('no credentials');
      this.signed.push(key);
      return { url: `https://bucket.example.test/${key}?X-Amz-Signature=abc`, expiresAt: '2026-10-12T00:05:00.000Z' };
    },
  };
}

async function startApp(jobs) {
  const server = createApp({ verifier, checkActive: async () => true, jobs }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { token, body, method = body ? 'POST' : 'GET' } = {}) => fetch(`${base}${path}`, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

const manualFields = {
  email: 'tan.wei@example.test', phoneNumber: '6591234567', address: '1 Example Road', city: 'Singapore',
  state: 'Singapore', country: 'Singapore', postalCode: '123456', employmentStatus: 'Employed',
  occupation: 'Engineer', employerName: 'Example Pte Ltd', sourceOfIncome: 'Salary', annualIncomeBracket: '60k–100k',
};

let db;
let storage;
let app;
test.beforeEach(async () => {
  db = fakeDb();
  storage = fakeStorage();
  app = await startApp(createJobs({ db, storage }));
});
test.afterEach(() => app.close());

test('an agent starts a job: 201, Open, no clientId, and an upload URL for this job only', async () => {
  const res = await app.call('/api/onboarding/jobs', { token: 'agent', body: { docType: 'NRIC', manualFields } });
  assert.equal(res.status, 201);
  const job = await res.json();
  assert.match(job.jobId, /^[0-9a-f-]{36}$/);
  assert.equal(job.status, 'Open');
  assert.equal(job.clientId, null);
  assert.equal(job.docType, 'NRIC');
  assert.equal(job.createdBy, AGENT_ID);
  assert.deepEqual(job.manualFields, manualFields);
  assert.equal(job.extractedFields, null);
  // Object-scoped: signed for exactly onboarding/{jobId}/..., the prefix crm-extraction listens on.
  assert.deepEqual(storage.signed, [`onboarding/${job.jobId}/document`]);
  assert.ok(job.uploadUrl.includes(`onboarding/${job.jobId}/document`));
  assert.equal(job.uploadUrlExpiresAt, '2026-10-12T00:05:00.000Z');
  assert.equal(db.state.jobs.get(job.jobId).s3_object_key, `onboarding/${job.jobId}/document`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  // No back requested: no second URL.
  assert.equal(job.hasBack, false);
  assert.equal(job.backUploadUrl, undefined);
});

test('an NRIC job with includeBack also gets an upload URL for the back of the card', async () => {
  const res = await app.call('/api/onboarding/jobs', { token: 'agent', body: { docType: 'NRIC', manualFields, includeBack: true } });
  assert.equal(res.status, 201);
  const job = await res.json();
  assert.equal(job.hasBack, true);
  assert.deepEqual(storage.signed, [`onboarding/${job.jobId}/document`, `onboarding/${job.jobId}/document-back`]);
  assert.ok(job.backUploadUrl.includes(`onboarding/${job.jobId}/document-back`));
  assert.equal(job.backUploadUrlExpiresAt, '2026-10-12T00:05:00.000Z');
  assert.equal(db.state.jobs.get(job.jobId).back_object_key, `onboarding/${job.jobId}/document-back`);
  assert.equal(db.state.audit[0].afterValue.hasBack, true);
});

test('includeBack must be a boolean, and only an NRIC has a back', async () => {
  for (const [body, issue] of [
    [{ docType: 'Passport', manualFields, includeBack: true }, 'only an NRIC has a back to upload'],
    [{ docType: 'NRIC', manualFields, includeBack: 'yes' }, 'must be true or false'],
  ]) {
    const res = await app.call('/api/onboarding/jobs', { token: 'agent', body });
    assert.equal(res.status, 400);
    assert.deepEqual((await res.json()).error.details, [{ field: 'includeBack', issue }]);
  }
  assert.equal(db.state.jobs.size, 0);
});

test('job creation is audited in the same transaction: jobId, createdBy, docType, no personal data', async () => {
  const res = await app.call('/api/onboarding/jobs', { token: 'agent', body: { docType: 'Passport', manualFields } });
  const { jobId } = await res.json();
  assert.equal(db.state.transactions, 1);
  assert.equal(db.state.audit.length, 1);
  const entry = db.state.audit[0];
  assert.equal(entry.crudAction, 'Create');
  assert.equal(entry.entityId, jobId);
  assert.equal(entry.agentId, AGENT_ID);
  assert.deepEqual(entry.afterValue, { jobId, createdBy: AGENT_ID, docType: 'Passport', hasBack: false, status: 'Open' });
  assert.doesNotMatch(JSON.stringify(entry), /example\.test|6591234567|Example Road/);
});

test('manualFields may be partial: the agent can complete them on review', async () => {
  const res = await app.call('/api/onboarding/jobs', {
    token: 'agent', body: { docType: 'NRIC', manualFields: { email: '  a@example.test ' } },
  });
  assert.equal(res.status, 201);
  assert.deepEqual((await res.json()).manualFields, { email: 'a@example.test' });
});

test('createdBy comes from the token, never the body', async () => {
  const res = await app.call('/api/onboarding/jobs', {
    token: 'agent', body: { docType: 'NRIC', manualFields: {}, createdBy: OTHER_AGENT_ID },
  });
  assert.equal(res.status, 400);
  assert.equal(db.state.jobs.size, 0);
});

for (const [name, body, field] of [
  ['missing docType', { manualFields }, 'docType'],
  ['unknown docType', { docType: 'DrivingLicence', manualFields }, 'docType'],
  ['missing manualFields', { docType: 'NRIC' }, 'manualFields'],
  ['manualFields as an array', { docType: 'NRIC', manualFields: [] }, 'manualFields'],
  ['an identity field typed in by hand', { docType: 'NRIC', manualFields: { firstName: 'Wei' } }, 'manualFields.firstName'],
  ['a non-string value', { docType: 'NRIC', manualFields: { phoneNumber: 6591234567 } }, 'manualFields.phoneNumber'],
  ['an empty value', { docType: 'NRIC', manualFields: { occupation: '   ' } }, 'manualFields.occupation'],
  ['an over-long value', { docType: 'NRIC', manualFields: { address: 'x'.repeat(255) } }, 'manualFields.address'],
]) {
  test(`${name} gets 400 VALIDATION_FAILED and creates nothing`, async () => {
    const res = await app.call('/api/onboarding/jobs', { token: 'agent', body });
    assert.equal(res.status, 400);
    const { error } = await res.json();
    assert.equal(error.code, 'VALIDATION_FAILED');
    assert.equal(error.details[0].field, field);
    assert.equal(db.state.jobs.size, 0);
    assert.equal(storage.signed.length, 0);
  });
}

test('a JSON array body gets 400', async () => {
  const res = await app.call('/api/onboarding/jobs', { token: 'agent', body: [] });
  assert.equal(res.status, 400);
});

test('only Agents start jobs: an Admin gets 403', async () => {
  const res = await app.call('/api/onboarding/jobs', { token: 'admin', body: { docType: 'NRIC', manualFields } });
  assert.equal(res.status, 403);
  assert.equal(db.state.jobs.size, 0);
});

test('if the upload URL cannot be signed, no job is created', async () => {
  await app.close();
  app = await startApp(createJobs({ db, storage: fakeStorage({ fail: true }) }));
  const res = await app.call('/api/onboarding/jobs', { token: 'agent', body: { docType: 'NRIC', manualFields } });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.error.code, 'INTERNAL_ERROR');
  assert.doesNotMatch(JSON.stringify(body), /no credentials/);
  assert.equal(db.state.transactions, 0);
});

async function startJob(token = 'agent') {
  const res = await app.call('/api/onboarding/jobs', { token, body: { docType: 'NRIC', manualFields } });
  return (await res.json()).jobId;
}

test('the agent who started a job can read it, without the upload URL', async () => {
  const jobId = await startJob();
  const res = await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'agent' });
  assert.equal(res.status, 200);
  const job = await res.json();
  assert.equal(job.jobId, jobId);
  assert.equal(job.status, 'Open');
  assert.equal(job.uploadUrl, undefined);
  assert.equal(job.s3ObjectKey, undefined);
});

test('a finished draft is returned with extracted fields and a numeric confidence', async () => {
  const jobId = await startJob();
  Object.assign(db.state.jobs.get(jobId), {
    status: 'ManualReview',
    extracted_fields: { fullName: { value: 'TAN WEI', confidence: 97.1 } },
    overall_confidence: '82.50', // pg returns numeric as a string
  });
  const job = await (await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'agent' })).json();
  assert.equal(job.status, 'ManualReview');
  assert.deepEqual(job.extractedFields, { fullName: { value: 'TAN WEI', confidence: 97.1 } });
  assert.equal(job.overallConfidence, 82.5);
  assert.deepEqual(job.manualFields, manualFields);
});

test('reading a job is audited as a Read in the same transaction, without the draft', async () => {
  const jobId = await startJob();
  const before = db.state.audit.length;
  await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'agent' });
  assert.deepEqual(db.state.audit.slice(before), [{ crudAction: 'Read', entityId: jobId, agentId: AGENT_ID }]);
  // The Admin's read is recorded under the Admin.
  await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'admin' });
  assert.equal(db.state.audit.at(-1).agentId, ADMIN_ID);
});

test("another agent cannot read the job (403), and nothing is audited as read", async () => {
  const jobId = await startJob();
  const before = db.state.audit.length;
  const res = await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'other' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, 'FORBIDDEN');
  assert.equal(db.state.audit.length, before);
});

test('an Admin can read any job', async () => {
  const jobId = await startJob();
  const res = await app.call(`/api/onboarding/jobs/${jobId}`, { token: 'admin' });
  assert.equal(res.status, 200);
});

test('an unknown jobId gets 404, a malformed one 400', async () => {
  const missing = await app.call('/api/onboarding/jobs/44444444-4444-4444-8444-444444444444', { token: 'agent' });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');
  assert.equal(db.state.audit.length, 0);
  const malformed = await app.call('/api/onboarding/jobs/not-a-uuid', { token: 'agent' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, 'VALIDATION_FAILED');
});
