'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createClientRecord } = require('../src/clients/service');
const { validateClientInput } = require('../src/clients/validation');
const { input } = require('./creation-fixtures');

process.env.DB_SCHEMA = 'clients';
const clientId = '33333333-3333-4333-8333-333333333333';
const options = {
  input: validateClientInput(input(), new Date('2026-10-14T00:00:00Z')),
  agentId: '11111111-1111-4111-8111-111111111111',
  assignedAgentId: '22222222-2222-4222-8222-222222222222',
  verificationStatus: 'Verified', source: 'ManualUpload'
};

test('createClientRecord directly writes a source-only Create audit', async () => {
  const calls = [];
  const tx = { query: async (sql, values) => {
    calls.push({ sql, values });
    return { rows: sql.includes('INSERT INTO clients.client')
      ? [{ client_id: clientId }] : [{ log_id: 'audit-id' }] };
  } };
  assert.equal(await createClientRecord(tx, options), clientId);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].values.slice(-4), [
    options.assignedAgentId, options.agentId, 'Verified', null
  ]);
  assert.match(calls[1].sql, /INSERT INTO clients.audit_log/);
  assert.deepEqual(calls[1].values, [
    'Create', clientId, null, null, '{"source":"ManualUpload"}', options.agentId
  ]);
});

test('createClientRecord translates email/phone conflicts without exposing personal data', async () => {
  for (const constraint of ['client_email_unique', 'client_phone_number_unique']) {
    let queries = 0;
    const tx = { query: async () => {
      queries++;
      throw Object.assign(new Error(`Duplicate ${options.input.email}`), { code: '23505', constraint });
    } };
    await assert.rejects(createClientRecord(tx, options), {
      code: 'DUPLICATE', message: 'A client already uses this email address or phone number.'
    });
    assert.equal(queries, 1);
  }
});

test('createClientRecord propagates audit failures and unrelated database errors', async () => {
  for (const error of [new Error('database unavailable'),
    Object.assign(new Error('duplicate onboarding job'), {
      code: '23505', constraint: 'client_onboarding_job_id_key'
    })]) {
    await assert.rejects(createClientRecord({ query: async () => { throw error; } }, options),
      caught => caught === error);
  }
  const auditError = new Error('audit unavailable');
  const tx = { query: async sql => {
    if (sql.includes('INSERT INTO clients.client')) return { rows: [{ client_id: clientId }] };
    throw auditError;
  } };
  await assert.rejects(createClientRecord(tx, options), caught => caught === auditError);
});
