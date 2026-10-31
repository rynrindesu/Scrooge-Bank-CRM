'use strict';
// IDT-96/97: confirm a reviewed draft (client created through client-service's
// Path 2) and discard a job. The database and client-service are faked.
process.env.SERVICE_NAME = 'documents-service';
process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.test';
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('@crm/shared');
const { createApp } = require('../../src/app');
const { createJobs } = require('../../src/jobs');
const { draftFields, confirmKey, uuidV5, maskAuditValue } = require('../../src/draft');
const { confirmJobInput, discardJobInput } = require('../../src/validation');

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const JOB_ID = '44444444-4444-4444-8444-444444444444';
const CLIENT_ID = '55555555-5555-4555-8555-555555555555';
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

const manualFields = {
  email: 'tan.wei@example.test', phoneNumber: '+6591234567', address: '1 Example Road', city: 'Singapore',
  state: 'Singapore', country: 'Singapore', postalCode: '123456', employmentStatus: 'Student',
  sourceOfIncome: 'Family Support', annualIncomeBracket: 'Below SGD 30,000',
};
const extractedFields = {
  fullName: { value: 'TAN WEI MING', confidence: 99.2 },
  firstName: { value: 'WEI MING', confidence: 99.2 },
  lastName: { value: 'TAN', confidence: 99.2 },
  idNumber: { value: 'S1234567D', confidence: 98.7 },
  dateOfBirth: { value: '1990-01-02', confidence: 97.1 },
  gender: { value: 'Male', confidence: 99.9 },
  countryOfBirth: { value: 'SINGAPORE', confidence: 96.4 },
};

function jobRow(overrides = {}) {
  const at = new Date('2026-10-18T01:00:00Z');
  return {
    job_id: JOB_ID, doc_type: 'NRIC', s3_object_key: `onboarding/${JOB_ID}/document`, manual_fields: manualFields,
    extracted_fields: extractedFields, overall_confidence: '97.25', status: 'ExtractionReady', extraction_error: null,
    discarded_reason: null, client_id: null, created_by: AGENT_ID, created_at: at, updated_at: at,
    confirmed_at: null, discarded_at: null, ...overrides,
  };
}

/** One job row; UPDATEs apply only when the transaction commits. */
function fakeDb(row) {
  const state = { row, audit: [], calls: [], committed: 0 };
  state.withTransaction = async (fn) => {
    const pending = { row: null, audit: [] };
    const tx = {
      async query(sql, params) {
        state.calls.push(sql);
        if (/^SELECT \* FROM onboarding_job WHERE job_id = \$1( FOR UPDATE)?$/.test(sql))
          return { rows: state.row && state.row.job_id === params[0] ? [state.row] : [] };
        const at = new Date('2026-10-18T02:00:00Z');
        if (/SET status = 'Confirmed'/.test(sql)) {
          pending.row = { ...state.row, status: 'Confirmed', client_id: params[1], confirmed_at: at, updated_at: at };
          return { rows: [pending.row] };
        }
        if (/SET status = 'Discarded'/.test(sql)) {
          pending.row = { ...state.row, status: 'Discarded', discarded_reason: params[1], discarded_at: at, updated_at: at };
          return { rows: [pending.row] };
        }
        throw new Error(`unexpected query: ${sql}`);
      },
    };
    state.writeAudit = async (auditTx, entry) => {
      assert.equal(auditTx, tx, 'audit must use the same transaction');
      pending.audit.push(entry);
    };
    const result = await fn(tx);
    if (pending.row) state.row = pending.row;
    state.audit.push(...pending.audit);
    state.committed += 1;
    return result;
  };
  return state;
}

/** Stands in for client-service: records calls, answers with `respond(call)`. */
function fakeClientService(respond = () => ({ status: 201, data: { clientId: CLIENT_ID, documentId: 'd', verificationStatus: 'Verified' } })) {
  const calls = [];
  const callService = async (url, options) => {
    calls.push({ url, ...options });
    return respond(calls.at(-1));
  };
  return { calls, callService };
}

async function startApp(jobs) {
  const server = createApp({ verifier, checkActive: async () => true, jobs }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { token = 'agent', body, method = 'POST' } = {}) => fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

function setup(row = jobRow(), respond) {
  const db = fakeDb(row);
  const client = fakeClientService(respond);
  const storage = { viewed: [], async presignView(key) { this.viewed.push(key); return { url: `https://s3.test/${key}?sig`, expiresAt: '2026-10-20T00:05:00.000Z' }; } };
  const jobs = createJobs({
    db, storage, callService: client.callService, clientServiceUrl: () => 'http://client.test/',
  });
  return { db, client, jobs };
}

const confirmPath = `/api/onboarding/jobs/${JOB_ID}/confirm`;
const discardPath = `/api/onboarding/jobs/${JOB_ID}/discard`;

test('the draft shows extracted countries by their list name, and keeps unlisted ones as read', () => {
  const row = (extracted) => ({ doc_type: 'Passport', manual_fields: {}, extracted_fields: extracted });
  const draft = draftFields(row({ nationality: { value: 'D', confidence: 97 }, countryOfBirth: { value: 'SINGAPORE', confidence: 99 } }));
  assert.equal(draft.nationality, 'Germany');
  assert.equal(draft.countryOfBirth, 'Singapore');
  assert.equal(draftFields(row({ nationality: { value: 'JPN', confidence: 97 } })).nationality, 'Japan');
  assert.equal(draftFields(row({ nationality: { value: 'MYS', confidence: 97 } })).nationality, 'Malaysia');
  assert.equal(draftFields(row({ nationality: { value: 'XXA', confidence: 97 } })).nationality, 'XXA');
});

test('the draft merges manual and extracted fields in client field names', () => {
  const draft = draftFields(jobRow());
  assert.equal(draft.fullName, 'TAN WEI MING');
  assert.equal(draft.identityNumber, 'S1234567D');
  assert.equal(draft.email, 'tan.wei@example.test');
  assert.equal(draft.nationality, null);
  const passport = draftFields(jobRow({
    doc_type: 'Passport', extracted_fields: { passportNumber: { value: 'K1234567A', confidence: 90 }, idNumber: { value: 'x' } },
  }));
  assert.equal(passport.identityNumber, 'K1234567A');
  // Before extraction finishes the draft is just the manual fields.
  assert.equal(draftFields(jobRow({ extracted_fields: null })).fullName, null);
});

test('an address read from the back of the NRIC fills the draft\'s address and postal code', () => {
  const draft = draftFields(jobRow({
    extracted_fields: { address: { value: 'BLK 123 ANG MO KIO AVE 3, #12-34', confidence: 99 }, postalCode: { value: '560123', confidence: 99 } },
  }));
  assert.equal(draft.address, 'BLK 123 ANG MO KIO AVE 3, #12-34');
  assert.equal(draft.postalCode, '560123');
  // Without a back the agent's own address stays.
  assert.equal(draftFields(jobRow()).address, jobRow().manual_fields.address);
});

test('the confirm key is a stable UUID v5 per job', () => {
  assert.equal(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
  assert.equal(confirmKey(JOB_ID), confirmKey(JOB_ID));
  assert.notEqual(confirmKey(JOB_ID), confirmKey(CLIENT_ID));
  assert.match(confirmKey(JOB_ID), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('confirm and discard bodies are shape-checked', () => {
  const { fields } = confirmJobInput({ fields: { fullName: ' Tan ', email: '', nationality: null } });
  assert.equal(fields.fullName, 'Tan');
  assert.equal(fields.email, null);
  assert.ok('annualIncomeBracket' in fields);
  for (const body of [null, {}, { fields: [] }, { fields: {}, extra: 1 }, { fields: { identityType: 'NRIC' } },
    { fields: { verificationStatus: 'Verified' } }, { fields: { email: 5 } }, { fields: { email: 'x'.repeat(255) } }]) {
    assert.throws(() => confirmJobInput(body), { code: 'VALIDATION_FAILED' }, JSON.stringify(body));
  }
  assert.deepEqual(discardJobInput({ reason: ' Blurry image ' }), { reason: 'Blurry image' });
  for (const body of [null, {}, { reason: '  ' }, { reason: 'x'.repeat(501) }, { reason: 'a\u0000b' }, { reason: 'ok', extra: 1 }])
    assert.throws(() => discardJobInput(body), { code: 'VALIDATION_FAILED' }, JSON.stringify(body));
});

test('confirm creates the client through client-service and only then marks the job Confirmed', async (t) => {
  const { db, client, jobs } = setup();
  const app = await startApp(jobs);
  t.after(app.close);
  const fields = { ...draftFields(jobRow()), email: 'corrected@example.test' };

  const res = await app.call(confirmPath, { body: { fields } });
  assert.equal(res.status, 200);
  const job = await res.json();
  assert.equal(job.status, 'Confirmed');
  assert.equal(job.clientId, CLIENT_ID);
  assert.ok(job.confirmedAt);

  assert.equal(client.calls.length, 1);
  const call = client.calls[0];
  assert.equal(call.url, 'http://client.test/api/clients');
  assert.equal(call.method, 'POST');
  assert.equal(call.idempotencyKey, confirmKey(JOB_ID));
  assert.deepEqual(call.body, {
    onboardingJobId: JOB_ID, agentId: AGENT_ID, objectKey: `onboarding/${JOB_ID}/document`,
    extractedFields, confidenceScore: 97.25,
    client: { ...fields, identityType: 'NRIC', reviewed: true },
  });

  // Corrected field (masked), status change, then the client-created entry.
  assert.deepEqual(db.audit.map((a) => a.attributeName), ['email', 'status', 'confirmation']);
  assert.deepEqual(db.audit[0], {
    crudAction: 'Update', entityId: JOB_ID, attributeName: 'email',
    beforeValue: 't***@example.test', afterValue: 'c***@example.test', agentId: AGENT_ID,
  });
  assert.deepEqual([db.audit[1].beforeValue, db.audit[1].afterValue], ['ExtractionReady', 'Confirmed']);
  assert.deepEqual(db.audit[2].afterValue, {
    outcome: 'ClientCreated', clientId: CLIENT_ID, idempotencyKey: confirmKey(JOB_ID), confirmedAt: db.row.confirmed_at,
  });
});

test('a rejected client creation is audited, keeps the job open and returns the reason to the agent', async (t) => {
  const { db, jobs } = setup(jobRow({ status: 'ManualReview' }), () => {
    throw new AppError('DUPLICATE', 'A client already uses this email address or phone number.');
  });
  const app = await startApp(jobs);
  t.after(app.close);

  const res = await app.call(confirmPath, { body: { fields: draftFields(jobRow()) } });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, 'DUPLICATE');
  assert.equal(db.row.status, 'ManualReview');
  assert.equal(db.row.client_id, null);
  assert.equal(db.committed, 1, 'the rejection audit row is committed');
  assert.deepEqual(db.audit, [{
    crudAction: 'Update', entityId: JOB_ID, attributeName: 'confirmation', agentId: AGENT_ID,
    afterValue: {
      outcome: 'Rejected', errorCode: 'DUPLICATE', reason: 'A client already uses this email address or phone number.',
      idempotencyKey: confirmKey(JOB_ID),
    },
  }]);
});

test('client-service validation details come back unchanged so the form can highlight the field', async (t) => {
  const { jobs } = setup(jobRow(), () => {
    throw new AppError('VALIDATION_FAILED', 'Check the highlighted fields.', [{ field: 'postalCode', issue: 'Enter a valid postal code for this country.' }]);
  });
  const app = await startApp(jobs);
  t.after(app.close);
  const res = await app.call(confirmPath, { body: { fields: draftFields(jobRow()) } });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).error.details, [{ field: 'postalCode', issue: 'Enter a valid postal code for this country.' }]);
});

test('confirm needs a finished draft, the job owner and an Agent', async (t) => {
  for (const [status, message] of [
    ['Open', /not finished/], ['ExtractionPending', /not finished/],
    ['Confirmed', /already confirmed/], ['Discarded', /cannot be confirmed/],
  ]) {
    const { client, jobs } = setup(jobRow({ status }));
    await assert.rejects(jobs.confirm({ userId: AGENT_ID, role: 'Agent' }, JOB_ID, confirmJobInput({ fields: {} })),
      { code: 'INVALID_STATE', message });
    assert.equal(client.calls.length, 0);
  }
  const { client, jobs } = setup();
  const app = await startApp(jobs);
  t.after(app.close);
  assert.equal((await app.call(confirmPath, { token: 'other', body: { fields: {} } })).status, 403);
  assert.equal((await app.call(confirmPath, { token: 'admin', body: { fields: {} } })).status, 403);
  assert.equal((await app.call('/api/onboarding/jobs/not-a-uuid/confirm', { body: { fields: {} } })).status, 400);
  assert.equal((await app.call(`/api/onboarding/jobs/${CLIENT_ID}/confirm`, { body: { fields: {} } })).status, 404);
  assert.equal(client.calls.length, 0);
});

test('discard records the reason and the status at the time, from any non-terminal status', async (t) => {
  const { db, jobs } = setup(jobRow({ status: 'ExtractionPending' }));
  const app = await startApp(jobs);
  t.after(app.close);
  const res = await app.call(discardPath, { method: 'PUT', body: { reason: 'Client withdrew' } });
  assert.equal(res.status, 200);
  const job = await res.json();
  assert.equal(job.status, 'Discarded');
  assert.equal(job.discardedReason, 'Client withdrew');
  assert.ok(job.discardedAt);
  assert.deepEqual(db.audit, [{
    crudAction: 'Update', entityId: JOB_ID, attributeName: 'status', beforeValue: 'ExtractionPending',
    afterValue: { status: 'Discarded', discardedReason: 'Client withdrew', discardedAt: db.row.discarded_at },
    agentId: AGENT_ID,
  }]);
});

test('Confirmed and Discarded jobs cannot be discarded, and only the owner can discard', async (t) => {
  for (const status of ['Confirmed', 'Discarded']) {
    const { db, jobs } = setup(jobRow({ status }));
    await assert.rejects(jobs.discard({ userId: AGENT_ID, role: 'Agent' }, JOB_ID, { reason: 'x' }), { code: 'INVALID_STATE' });
    assert.equal(db.audit.length, 0);
  }
  const { jobs } = setup();
  const app = await startApp(jobs);
  t.after(app.close);
  assert.equal((await app.call(discardPath, { method: 'PUT', token: 'other', body: { reason: 'x' } })).status, 403);
  assert.equal((await app.call(discardPath, { method: 'PUT', body: {} })).status, 400);
});

test('audit masks keep only a hint of personal values', () => {
  assert.equal(maskAuditValue('identityNumber', 'S1234567D'), '***D');
  assert.equal(maskAuditValue('phoneNumber', '+6591234567'), '***4567');
  assert.equal(maskAuditValue('dateOfBirth', '1990-01-02'), '****-**-**');
  assert.equal(maskAuditValue('occupation', 'Engineer'), 'Engineer');
  assert.equal(maskAuditValue('email', null), null);
});

test('the document link: owner or Admin only, audited, and not before an upload', async (t) => {
  const { db, jobs } = setup();
  const app = await startApp(jobs);
  t.after(app.close);
  const res = await app.call(`/api/onboarding/jobs/${JOB_ID}/document`, { method: 'GET', body: undefined });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { url: `https://s3.test/onboarding/${JOB_ID}/document?sig`, expiresAt: '2026-10-20T00:05:00.000Z' });
  assert.deepEqual(db.audit, [{ crudAction: 'Read', entityId: JOB_ID, afterValue: { document: 'viewed', side: 'front' }, agentId: AGENT_ID }]);
  assert.equal((await app.call(`/api/onboarding/jobs/${JOB_ID}/document`, { method: 'GET', token: 'admin', body: undefined })).status, 200);
  assert.equal((await app.call(`/api/onboarding/jobs/${JOB_ID}/document`, { method: 'GET', token: 'other', body: undefined })).status, 403);
  assert.equal((await app.call(`/api/onboarding/jobs/${CLIENT_ID}/document`, { method: 'GET', body: undefined })).status, 404);

  const open = setup(jobRow({ status: 'Open' }));
  await assert.rejects(open.jobs.document({ userId: AGENT_ID, role: 'Agent' }, JOB_ID), { code: 'INVALID_STATE' });
  // No back was uploaded for this job; side must be front or back.
  assert.equal((await app.call(`/api/onboarding/jobs/${JOB_ID}/document?side=back`, { method: 'GET', body: undefined })).status, 404);
  assert.equal((await app.call(`/api/onboarding/jobs/${JOB_ID}/document?side=inside`, { method: 'GET', body: undefined })).status, 400);
});

test('the back of an NRIC can be viewed too, and the read records which side', async (t) => {
  const { db, jobs } = setup(jobRow({ back_object_key: `onboarding/${JOB_ID}/document-back` }));
  const app = await startApp(jobs);
  t.after(app.close);
  const res = await app.call(`/api/onboarding/jobs/${JOB_ID}/document?side=back`, { method: 'GET', body: undefined });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).url, `https://s3.test/onboarding/${JOB_ID}/document-back?sig`);
  assert.deepEqual(db.audit.at(-1).afterValue, { document: 'viewed', side: 'back' });
});
