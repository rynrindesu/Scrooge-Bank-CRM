'use strict';
process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');
const shared = require('@crm/shared');
const { createApp } = require('../src/app');
const { createClientsController } = require('../src/clients/controller');
const { createClientsRouter } = require('../src/clients/routes');
const { createClients } = require('../src/clients/service');
const { validateOnboardingInput } = require('../src/clients/validation');
const { createDocumentStorage } = require('../src/documents/storage');
const { fakeDb } = require('./fake-db');
const { input } = require('./creation-fixtures');
const { AGENT_A, auth, serve } = require('./helpers');

const now = new Date('2026-10-18T00:00:00Z');
const jobId = '44444444-4444-4444-8444-444444444444';
const clientId = '55555555-5555-4555-8555-555555555555';
const documentId = '66666666-6666-4666-8666-666666666666';
const extractedFields = { fullName: { value: 'EXAMPLE CLIENT', confidence: 99.1 } };

function body(overrides = {}) {
  return {
    onboardingJobId: jobId, agentId: AGENT_A, objectKey: `onboarding/${jobId}/document`,
    extractedFields, confidenceScore: 97.25, client: input({ email: 'autofill@example.test' }),
    ...overrides
  };
}

const stored = {
  bucketName: 'test-bucket', objectKey: `onboarding/${jobId}/document`, objectVersionId: 'v1',
  uploadedAt: new Date('2026-10-18T01:00:00Z'), contentType: 'image/png', sizeBytes: 1234, sha256: null
};

// Answers the queries createFromOnboarding makes, with an optional saved claim.
function respond({ previous } = {}) {
  return async (sql) => {
    if (sql.includes('INSERT INTO clients.command_result')) return { rowCount: previous ? 0 : 1, rows: [] };
    if (sql.includes('SELECT request_hash')) return { rows: [previous] };
    if (sql.includes('INSERT INTO clients.client_document')) return { rows: [{ document_id: documentId }] };
    if (sql.includes('INSERT INTO clients.client')) return { rows: [{ client_id: clientId }] };
    return { rows: [] };
  };
}

test('Path 2 input checks the job, key, extraction data and every Path 1 client rule', () => {
  const parsed = validateOnboardingInput(body(), now);
  assert.equal(parsed.onboardingJobId, jobId);
  assert.equal(parsed.input.email, 'autofill@example.test');
  assert.equal(parsed.confidenceScore, 97.25);
  for (const overrides of [
    { onboardingJobId: 'job' }, { agentId: undefined }, { objectKey: 'manual/x.png' },
    { objectKey: `onboarding/${randomUUID()}/document` }, { objectKey: `onboarding/${jobId}/../x` },
    { extractedFields: [] }, { confidenceScore: 101 }, { confidenceScore: '90' },
    { verificationStatus: 'Verified' }, { client: input({ email: 'bad' }) }, { client: input({ reviewed: false }) }
  ]) {
    assert.throws(() => validateOnboardingInput(body(overrides), now), { code: 'VALIDATION_FAILED' }, JSON.stringify(overrides));
  }
  assert.equal(validateOnboardingInput(body({ extractedFields: undefined, confidenceScore: undefined }), now).extractedFields, null);
});

test('Path 2 creates a Verified client and an AutofillExtraction document pointing at the onboarding upload', async () => {
  const state = fakeDb(respond());
  const heads = [];
  const service = createClients(state.db, { describeUpload: async ({ objectKey }) => { heads.push(objectKey); return stored; } });
  const { input: client, ...details } = validateOnboardingInput(body(), now);
  const key = randomUUID();
  const result = await service.createFromOnboarding({ ...details, idempotencyKey: key, input: client });

  assert.deepEqual(result, { clientId, documentId, verificationStatus: 'Verified' });
  assert.deepEqual(heads, [`onboarding/${jobId}/document`]);
  const insert = state.queries.find(q => q.sql.includes('INSERT INTO clients.client\n'));
  assert.deepEqual(insert.params.slice(-4), [AGENT_A, AGENT_A, 'Verified', jobId]);
  const doc = state.queries.find(q => q.sql.includes('INSERT INTO clients.client_document'));
  assert.equal(doc.params[8], 'AutofillExtraction');
  assert.equal(doc.params[3], `onboarding/${jobId}/document`);
  assert.deepEqual(JSON.parse(doc.params[12]), extractedFields);
  assert.equal(doc.params[13], 97.25);
  // The client's Create audit names the job and key, never the personal fields.
  assert.deepEqual(JSON.parse(state.audits[0].afterValue),
    { source: 'AutofillExtraction', onboardingJobId: jobId, idempotencyKey: key });
  assert.equal(state.audits[0].agentId, AGENT_A);
  assert.equal(state.committed, 1);
});

test('Path 2 replays a confirmed key, rejects changed details, and reports a reused job cleanly', async () => {
  const { input: client, ...details } = validateOnboardingInput(body(), now);
  const key = randomUUID();
  const first = fakeDb(respond());
  await createClients(first.db, { describeUpload: async () => stored })
    .createFromOnboarding({ ...details, idempotencyKey: key, input: client });
  const hash = first.queries.find(q => q.sql.includes('INSERT INTO clients.command_result')).params[3];
  const saved = { clientId, documentId, verificationStatus: 'Verified' };

  const replay = fakeDb(respond({ previous: { request_hash: hash, response_body: saved } }));
  assert.deepEqual(await createClients(replay.db, {}).createFromOnboarding({ ...details, idempotencyKey: key, input: client }), saved);
  assert.equal(replay.audits.length, 0);

  const changed = fakeDb(respond({ previous: { request_hash: 'a'.repeat(64), response_body: saved } }));
  await assert.rejects(createClients(changed.db, {}).createFromOnboarding({ ...details, idempotencyKey: key, input: client }),
    { code: 'IDEMPOTENCY_CONFLICT' });

  const reused = fakeDb(async sql => {
    if (sql.includes('INSERT INTO clients.client\n')) {
      throw Object.assign(new Error('dup'), { code: '23505', constraint: 'client_onboarding_job_id_key' });
    }
    return respond()(sql);
  });
  await assert.rejects(createClients(reused.db, {}).createFromOnboarding({ ...details, idempotencyKey: randomUUID(), input: client }),
    { code: 'DUPLICATE', message: 'A client was already created from this onboarding job.' });
});

test('Path 2 duplicate email/phone rolls back so the agent can correct and retry', async () => {
  const state = fakeDb(async sql => {
    if (sql.includes('INSERT INTO clients.client\n')) {
      throw Object.assign(new Error('dup'), { code: '23505', constraint: 'client_email_unique' });
    }
    return respond()(sql);
  });
  const { input: client, ...details } = validateOnboardingInput(body(), now);
  await assert.rejects(createClients(state.db, {}).createFromOnboarding({ ...details, idempotencyKey: randomUUID(), input: client }),
    { code: 'DUPLICATE' });
  assert.equal(state.committed, 0);
});

test('describeUpload HEADs the onboarding object and keeps only supported stored metadata', async () => {
  const calls = [];
  const storage = createDocumentStorage({ bucket: 'test-bucket', client: { send: async command => {
    calls.push(command.input);
    return { VersionId: 'v1', LastModified: stored.uploadedAt, ContentType: 'text/plain', ContentLength: 1234 };
  } } });
  const result = await storage.describeUpload({ objectKey: stored.objectKey });
  assert.deepEqual(calls, [{ Bucket: 'test-bucket', Key: stored.objectKey }]);
  assert.deepEqual(result, { ...stored, contentType: null });

  const missing = createDocumentStorage({ bucket: 'test-bucket', client: { send: async () => {
    throw Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } });
  } } });
  await assert.rejects(missing.describeUpload({ objectKey: stored.objectKey }), { code: 'INVALID_STATE' });
});

test('POST /api/clients takes service tokens on Path 2 only, and user tokens on Path 1 only', async t => {
  const calls = [];
  const fakeService = { createFromOnboarding: async args => { calls.push(args); return { clientId, documentId, verificationStatus: 'Verified' }; } };
  // The real router and controller in front of a fake service, so no database is needed.
  const app = express();
  app.use(express.json());
  app.use(shared.authenticate({ ...auth, serviceRoutes: [{ method: 'POST', path: '/api/clients' }] }));
  app.use('/api/clients', createClientsRouter(createClientsController(fakeService)));
  app.use(shared.errorHandler());
  const call = await serve(t, app);
  const json = (key = randomUUID(), payload = body()) => ({
    body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }
  });

  const created = await call('/api/clients', 'service', 'POST', json());
  assert.equal(created.status, 201);
  assert.equal(created.body.clientId, clientId);
  assert.equal(calls[0].agentId, AGENT_A);
  assert.equal(calls[0].onboardingJobId, jobId);

  // An Agent cannot use the JSON Path 2 body: Path 1 requires multipart.
  assert.equal((await call('/api/clients', 'agentA', 'POST', json())).status, 400);
  assert.equal((await call('/api/clients', 'service', 'POST', json('not-a-uuid'))).status, 400);
  assert.equal((await call('/api/clients', 'service', 'POST', json(undefined, body({ objectKey: 'manual/x' })))).status, 400);
  // Other client routes still reject service tokens.
  assert.equal((await call('/api/clients', 'service')).status, 403);
  assert.equal(calls.length, 1);
});

test('the app lets service tokens reach Path 2 on POST /api/clients, but not the client list', async t => {
  const call = await serve(t, createApp({ ...auth, db: { withTransaction: async () => { throw new Error('unexpected'); } } }));
  // Reaches Path 2 validation (400), rather than the 403 non-service routes give service tokens.
  assert.equal((await call('/api/clients', 'service', 'POST', { headers: { 'Idempotency-Key': randomUUID() } })).status, 400);
  assert.equal((await call('/api/clients', 'service')).status, 403);
});
