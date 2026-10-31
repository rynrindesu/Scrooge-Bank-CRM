'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');
const { randomUUID } = require('node:crypto');
const { input, image, form } = require('./creation-fixtures');

// Only an explicitly configured disposable Unix-socket database is accepted.
// These tests seed data; never point them at a project or Aurora database.
const socket = process.env.CLIENT_TEST_SOCKET;
test('client GET endpoints against PostgreSQL as clients_svc', {
  skip: !socket && 'Set CLIENT_TEST_SOCKET to a disposable, migrated PostgreSQL instance'
}, async t => {
  assert.match(socket, /^\/(?:private\/)?tmp\/crm-client-api\.[^/]+$/);
  const pool = new Pool({
    host: socket, port: 55440, database: 'clients_api_test', user: 'clients_svc',
    max: 3, options: '-c search_path=clients'
  });
  t.after(() => pool.end());
  let failAudit = false;
  let failCommit = false;
  const db = {
    query: (sql, params) => pool.query(sql, params),
    withTransaction: async fn => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await fn({ query: (sql, params) => {
          if (failAudit && sql.includes('INSERT INTO clients.audit_log')) {
            throw new Error('Simulated audit failure');
          }
          return connection.query(sql, params);
        } });
        if (failCommit) throw new Error('Simulated transaction failure before commit');
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    }
  };

  const ids = [];
  for (let n = 1; n <= 3; n++) {
    const { rows } = await pool.query(`INSERT INTO clients.client (
      assigned_agent_id, created_by, full_name, identity_type, identity_number,
      date_of_birth, gender, email, phone_number, address, city, state, country,
      postal_code, employment_status, source_of_income, annual_income_bracket,
      verification_status, created_at
    ) VALUES ($1,$2,$3,'NRIC','TEST-IDENTITY','1990-01-02','Female',$4,$5,
      '123 Test Road','Singapore','Singapore','Singapore','123456','Student',
      'Family Support','Below SGD 30,000','Verified','2026-01-01T00:00:00Z')
    RETURNING client_id`, [
      n === 3 ? AGENT_B : AGENT_A, AGENT_A, `Test Client ${n}`,
      `client-${n}@example.test`, `+651234567${n}`
    ]);
    ids.push(rows[0].client_id);
  }
  const call = await serve(t, createApp({ ...auth, db }));
  const auditCount = async () => Number((await pool.query(
    'SELECT count(*) FROM clients.audit_log'
  )).rows[0].count);

  await t.test('list isolates assignment, minimizes fields and paginates tied dates', async () => {
    const result = await call('/api/clients');
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.body.page, 1);
    assert.equal(result.body.pageSize, 20);
    assert.equal(result.body.totalItems, 2);
    assert.deepEqual(Object.keys(result.body).sort(), ['items', 'page', 'pageSize', 'totalItems']);
    assert.deepEqual(result.body.items.map(x => x.clientId), ids.slice(0, 2).sort().reverse());
    for (const item of result.body.items) {
      assert.equal(item.assignedAgentId, AGENT_A);
      assert.equal(item.identityNumber, undefined);
      assert.equal(item.annualIncomeBracket, undefined);
    }
    const first = (await call('/api/clients?pageSize=1')).body;
    const second = (await call('/api/clients?pageSize=1&page=2')).body;
    assert.equal(first.page, 1);
    assert.equal(second.page, 2);
    for (const page of [first, second]) {
      assert.equal(page.pageSize, 1);
      assert.equal(page.totalItems, 2);
      assert.equal(page.items.length, 1);
    }
    assert.notEqual(first.items[0].clientId, second.items[0].clientId);
    assert.deepEqual((await call('/api/clients?page=100')).body, {
      items: [], page: 100, pageSize: 20, totalItems: 2
    });
    const otherAgent = (await call('/api/clients', 'agentB')).body;
    assert.deepEqual(otherAgent.items.map(x => x.clientId), [ids[2]]);
    assert.equal(otherAgent.totalItems, 1);
  });

  await t.test('deactivated clients are excluded from both items and totalItems', async () => {
    await pool.query("UPDATE clients.client SET status='Deactivated', deactivation_reason='Test deactivation' WHERE client_id = ANY($1)", [[ids[0], ids[2]]]);
    try {
      const result = await call('/api/clients');
      assert.equal(result.status, 200);
      assert.equal(result.body.totalItems, 1);
      assert.deepEqual(result.body.items.map(item => item.clientId), [ids[1]]);
      assert.ok(result.body.items.every(item => item.status === 'Active'));
      assert.deepEqual((await call('/api/clients?page=2&pageSize=1')).body, {
        items: [], page: 2, pageSize: 1, totalItems: 1
      });
      assert.deepEqual((await call('/api/clients', 'agentB')).body, {
        items: [], page: 1, pageSize: 20, totalItems: 0
      });
    } finally {
      await pool.query("UPDATE clients.client SET status='Active' WHERE client_id = ANY($1)", [[ids[0], ids[2]]]);
    }
  });

  await t.test('each list request writes one pagination-only Read audit, including empty pages', async () => {
    for (const [page, pageSize, token, agentId] of [
      [1, 1, 'agentA', AGENT_A], [100, 20, 'agentA', AGENT_A], [1, 20, 'agentB', AGENT_B]
    ]) {
      const previousIds = (await pool.query('SELECT log_id FROM clients.audit_log')).rows.map(row => row.log_id);
      const result = await call(`/api/clients?page=${page}&pageSize=${pageSize}`, token);
      assert.equal(result.status, 200);
      assert.equal(result.body.items.length, page === 100 ? 0 : 1);
      const { rows } = await pool.query('SELECT * FROM clients.audit_log WHERE NOT (log_id = ANY($1::uuid[]))', [previousIds]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].crud_action, 'Read');
      assert.equal(rows[0].entity_id, 'clients:list');
      assert.equal(rows[0].agent_id, agentId);
      assert.equal(rows[0].attribute_name, null);
      assert.equal(rows[0].before_value, null);
      assert.deepEqual(JSON.parse(rows[0].after_value), { page, pageSize });
    }
  });

  await t.test('audit or commit failure blocks populated and empty lists and rolls back the audit', async () => {
    const before = await auditCount();
    try {
      for (const mode of ['audit', 'commit']) {
        failAudit = mode === 'audit';
        failCommit = mode === 'commit';
        for (const path of ['/api/clients', '/api/clients?page=100']) {
          const result = await call(path);
          assert.equal(result.status, 500);
          assert.equal(result.body.error.code, 'INTERNAL_ERROR');
          assert.equal(result.body.items, undefined);
          assert.equal(result.body.totalItems, undefined);
          assert.equal(await auditCount(), before);
        }
      }
    } finally {
      failAudit = false;
      failCommit = false;
    }
  });

  await t.test('authorised profile is audited and preserves date-only/nullable fields', async () => {
    const result = await call(`/api/clients/${ids[0]}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.dateOfBirth, '1990-01-02');
    assert.equal(result.body.firstName, null);
    assert.equal(result.body.nationality, 'Singapore');
    const { rows } = await pool.query('SELECT * FROM clients.audit_log WHERE entity_id=$1', [ids[0]]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].crud_action, 'Read');
    assert.equal(rows[0].agent_id, AGENT_A);
    assert.equal(rows[0].entity_id, ids[0]);
    assert.equal(rows[0].after_value, null);
  });

  await t.test('missing and other-agent profiles return indistinguishable 404s without audits', async () => {
    const before = await auditCount();
    const hidden = await call(`/api/clients/${ids[2]}`);
    const missing = await call('/api/clients/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    for (const response of [hidden, missing]) {
      assert.equal(response.status, 404);
      assert.equal(response.body.error.code, 'NOT_FOUND');
      assert.equal(response.body.error.message, 'Client not found');
      assert.equal(response.body.fullName, undefined);
    }
    assert.equal(await auditCount(), before);
  });

  await t.test('reassignment removes creator access and gives the new Agent access', async () => {
    await pool.query('UPDATE clients.client SET assigned_agent_id=$1 WHERE client_id=$2', [AGENT_B, ids[0]]);
    assert.equal((await call(`/api/clients/${ids[0]}`)).status, 404);
    assert.equal((await call('/api/clients')).body.items.some(x => x.clientId === ids[0]), false);
    const result = await call(`/api/clients/${ids[0]}`, 'agentB');
    assert.equal(result.status, 200);
    assert.equal(result.body.createdBy, AGENT_A);
    assert.equal(result.body.assignedAgentId, AGENT_B);
  });

  await t.test('audit or transaction failures never return a profile or retain a partial audit', async () => {
    const before = await auditCount();
    for (const mode of ['audit', 'commit']) {
      failAudit = mode === 'audit';
      failCommit = mode === 'commit';
      const result = await call(`/api/clients/${ids[1]}`);
      assert.equal(result.status, 500);
      assert.equal(result.body.error.code, 'INTERNAL_ERROR');
      assert.equal(result.body.fullName, undefined);
      assert.equal(await auditCount(), before);
    }
    failAudit = false;
    failCommit = false;
  });
});

// Same file: run after the GET suite, whose audit-count assertions need isolation.
test('manual creation with real PostgreSQL and simulated document storage', {
  skip: !socket && 'Set CLIENT_TEST_SOCKET to a disposable, migrated PostgreSQL instance'
}, async t => {
  assert.match(socket, /^\/(?:private\/)?tmp\/crm-client-api\.[^/]+$/);
  const pool = new Pool({ host: socket, port: 55440, database: 'clients_api_test',
    user: 'clients_svc', max: 3, options: '-c search_path=clients' });
  t.after(() => pool.end());
  let failure;
  const objects = new Map();
  let uploads = 0;
  const storage = { ensureUploaded: async ({ objectKey, document }) => {
    uploads++;
    if (failure === 'upload') throw new Error('simulated upload failure');
    const stored = objects.get(objectKey) || { bucketName: 'test-only', objectKey,
      objectVersionId: 'test-version', uploadedAt: null, sha256: document.sha256 };
    objects.set(objectKey, stored);
    return stored;
  } };
  const db = {
    query: (sql, params) => pool.query(sql, params),
    withTransaction: async fn => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await fn({ query: (sql, params) => {
          if (failure === 'audit' && sql.includes('INSERT INTO clients.audit_log')) throw new Error('simulated audit failure');
          if (failure === 'document' && sql.includes('INSERT INTO clients.client_document')) throw new Error('simulated document failure');
          return connection.query(sql, params);
        } });
        if (failure === 'commit') throw new Error('simulated failure before commit');
        await connection.query('COMMIT');
        if (failure === 'lost-commit') throw new Error('simulated lost commit acknowledgement');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK'); throw error;
      } finally { connection.release(); }
    }
  };
  const call = await serve(t, createApp({ ...auth, db, storage }));
  const post = (payload, key, token = 'agentA', bytes = image) => call('/api/clients', token, 'POST', {
    body: form(payload, bytes), headers: { 'Idempotency-Key': key }
  });
  const counts = async () => (await pool.query(`SELECT
    (SELECT count(*) FROM clients.client) AS clients,
    (SELECT count(*) FROM clients.client_document) AS documents,
    (SELECT count(*) FROM clients.audit_log) AS audits,
    (SELECT count(*) FROM clients.command_result) AS commands`)).rows[0];
  let sequence = 0;
  const freshInput = () => input({ email: `manual-${++sequence}@example.test`, phoneNumber: `+659222${String(sequence).padStart(4, '0')}` });

  await t.test('creates one assigned, verified client, document and two audits; exact retry is read-only', async () => {
    const payload = freshInput();
    const key = randomUUID();
    const result = await post(payload, key);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const { clientId, documentId } = result.body;
    const client = (await pool.query('SELECT * FROM clients.client WHERE client_id=$1', [clientId])).rows[0];
    assert.equal(client.assigned_agent_id, AGENT_A);
    assert.equal(client.created_by, AGENT_A);
    assert.equal(client.verification_status, 'Verified');
    assert.equal(client.onboarding_job_id, null);
    const doc = (await pool.query('SELECT * FROM clients.client_document WHERE document_id=$1', [documentId])).rows[0];
    assert.equal(doc.client_id, clientId);
    assert.equal(doc.uploaded_by, AGENT_A);
    assert.equal(doc.source, 'ManualUpload');
    assert.equal(doc.content_type, 'image/png');
    assert.equal(doc.size_bytes, image.length);
    const audits = (await pool.query('SELECT * FROM clients.audit_log WHERE entity_id = ANY($1)', [[clientId, documentId]])).rows;
    assert.equal(audits.length, 2);
    assert.ok(audits.every(audit => audit.crud_action === 'Create' && audit.agent_id === AGENT_A));
    assert.equal(audits.find(audit => audit.entity_id === documentId).after_value, null);
    const before = await counts(); const uploaded = uploads;
    assert.deepEqual((await post(payload, key)).body, result.body);
    assert.deepEqual(await counts(), before);
    assert.equal(uploads, uploaded);
    assert.equal((await post({ ...payload, fullName: 'Changed' }, key)).body.error.code, 'IDEMPOTENCY_CONFLICT');
    await pool.query('UPDATE clients.client SET assigned_agent_id=$1 WHERE client_id=$2', [AGENT_B, clientId]);
    assert.equal((await post(payload, key)).status, 404);
  });

  await t.test('client Create audit stores only the manual source and no personal fields', async () => {
    const result = await post(freshInput(), randomUUID());
    assert.equal(result.status, 201);
    const { rows } = await pool.query(`SELECT after_value FROM clients.audit_log
      WHERE entity_id=$1 AND crud_action='Create'`, [result.body.clientId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].after_value, '{"source":"ManualUpload"}');
    assert.deepEqual(JSON.parse(rows[0].after_value), { source: 'ManualUpload' });
  });

  await t.test('missing identity document returns 400 without uploads or database writes', async () => {
    const before = await counts(); const uploaded = uploads;
    const result = await post(freshInput(), randomUUID(), 'agentA', null);
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'VALIDATION_FAILED');
    assert.equal(result.body.error.details[0].field, 'document');
    assert.deepEqual(await counts(), before);
    assert.equal(uploads, uploaded);
  });

  await t.test('concurrent retries create one result; keys are scoped to the Agent', async () => {
    const payload = freshInput(); const key = randomUUID(); const before = await counts();
    const results = await Promise.all([post(payload, key), post(payload, key)]);
    assert.ok(results.every(result => result.status === 201), JSON.stringify(results));
    assert.deepEqual(results[0].body, results[1].body);
    assert.equal(Number((await counts()).clients), Number(before.clients) + 1);
    const other = await post(freshInput(), key, 'agentB');
    assert.equal(other.status, 201);
    assert.notEqual(other.body.clientId, results[0].body.clientId);
  });

  await t.test('duplicate contacts and invalid multipart/file/payload do not upload or write', async () => {
    const payload = freshInput();
    assert.equal((await post(payload, randomUUID())).status, 201);
    const before = await counts(); const uploaded = uploads;
    assert.equal((await post({ ...freshInput(), email: payload.email }, randomUUID())).body.error.code, 'DUPLICATE');
    assert.equal((await post({ ...freshInput(), phoneNumber: payload.phoneNumber }, randomUUID())).body.error.code, 'DUPLICATE');
    assert.equal((await post({ ...freshInput(), assignedAgentId: AGENT_B }, randomUUID())).status, 400);
    assert.equal((await post(freshInput(), randomUUID(), 'agentA', Buffer.from('not an image'))).status, 400);
    assert.equal((await post(freshInput(), randomUUID(), 'agentA', Buffer.alloc(5 * 1024 * 1024 + 1))).status, 400);
    assert.equal((await post(freshInput(), randomUUID(), 'agentA', Buffer.alloc(0))).status, 400);
    const repeated = form(freshInput()); repeated.append('payload', '{}');
    assert.equal((await call('/api/clients', 'agentA', 'POST', { body: repeated, headers: { 'Idempotency-Key': randomUUID() } })).status, 400);
    assert.deepEqual(await counts(), before);
    assert.equal(uploads, uploaded);
  });

  await t.test('upload/document/audit/commit failures roll back all SQL; retries reuse uploaded files', async () => {
    for (const mode of ['upload', 'document', 'audit', 'commit']) {
      const payload = freshInput(); const key = randomUUID(); const before = await counts();
      failure = mode;
      const result = await post(payload, key);
      assert.equal(result.status, 503, mode);
      assert.deepEqual(await counts(), before, mode);
      const stored = objects.size;
      failure = undefined;
      assert.equal((await post(payload, key)).status, 201, mode);
      // The client audit now runs before the upload, inside createClientRecord.
      assert.equal(objects.size, stored + (['upload', 'audit'].includes(mode) ? 1 : 0));
    }
  });

  await t.test('lost commit acknowledgement is recovered without duplicate records or upload', async () => {
    const payload = freshInput(); const key = randomUUID();
    failure = 'lost-commit';
    assert.equal((await post(payload, key)).status, 503);
    const before = await counts(); const uploaded = uploads;
    failure = undefined;
    assert.equal((await post(payload, key)).status, 201);
    assert.deepEqual(await counts(), before);
    assert.equal(uploads, uploaded);
  });
});

// Keep this suite after the existing GET suite, which checks global audit counts.
test('account creation and listing against PostgreSQL', {
  skip: !socket && 'Set CLIENT_TEST_SOCKET to a disposable, migrated PostgreSQL instance'
}, async t => {
  const { createClientRecord } = require('../src/clients/service');
  const { validateClientInput } = require('../src/clients/validation');
  assert.match(socket, /^\/(?:private\/)?tmp\/crm-client-api\.[^/]+$/);
  const pool = new Pool({ host: socket, port: 55440, database: 'clients_api_test', user: 'clients_svc', max: 5 });
  t.after(() => pool.end());
  let failure;
  const db = {
    query: (sql, params) => pool.query(sql, params),
    withTransaction: async fn => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await fn({ query: (sql, params) => {
          if (failure === 'audit' && sql.includes('INSERT INTO clients.audit_log')) throw new Error('simulated audit failure');
          return connection.query(sql, params);
        } });
        if (failure === 'commit') throw new Error('simulated commit failure');
        await connection.query('COMMIT');
        if (failure === 'lost-commit') throw new Error('simulated lost commit acknowledgement');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK'); throw error;
      } finally { connection.release(); }
    }
  };
  const ids = {};
  let index = 0;
  for (const state of ['Verified', 'Pending', 'Rejected', 'Deactivated', 'OtherAgent']) {
    index++;
    ids[state] = await db.withTransaction(tx => createClientRecord(tx, {
      input: validateClientInput(input({ email: `account-client-${index}@example.test`, phoneNumber: `+659444000${index}` })),
      agentId: AGENT_A, assignedAgentId: state === 'OtherAgent' ? AGENT_B : AGENT_A,
      verificationStatus: ['Pending', 'Rejected'].includes(state) ? state : 'Verified', source: 'ManualUpload'
    }));
  }
  await pool.query("UPDATE clients.client SET status='Deactivated', deactivation_reason='Test deactivation' WHERE client_id=$1", [ids.Deactivated]);
  const call = await serve(t, createApp({ ...auth, db }));
  const payload = { type: 'Savings', currency: 'SGD', branchId: 'BR-012', initialDeposit: '1500' };
  const post = (clientId, key = randomUUID(), body = payload, token = 'agentA') => call(`/api/clients/${clientId}/accounts`, token, 'POST', {
    body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }
  });
  const counts = async () => (await pool.query(`SELECT
    (SELECT count(*) FROM clients.account) AS accounts,
    (SELECT count(*) FROM clients.command_result) AS commands,
    (SELECT count(*) FROM clients.audit_log WHERE crud_action='Create') AS creates`)).rows[0];

  await t.test('unverified, deactivated, inaccessible and missing clients cannot create accounts', async () => {
    const before = await counts();
    for (const state of ['Pending', 'Rejected', 'Deactivated']) {
      const result = await post(ids[state]);
      assert.equal(result.status, 409, state);
      assert.equal(result.body.error.code, 'INVALID_STATE');
    }
    for (const id of [ids.OtherAgent, randomUUID()]) {
      const result = await post(id);
      assert.equal(result.status, 404);
      assert.equal(result.body.error.message, 'Client not found');
      assert.equal((await call(`/api/clients/${id}/accounts`)).status, 404);
    }
    assert.deepEqual(await counts(), before);
  });

  await t.test('verified creation persists account and one Create audit; retries and conflicts are safe', async () => {
    const key = randomUUID();
    const result = await post(ids.Verified, key);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.clientId, ids.Verified);
    assert.equal(result.body.status, 'Active');
    assert.equal(result.body.type, 'Savings');
    assert.equal(result.body.branchId, payload.branchId);
    assert.equal(result.body.initialDeposit, '1500.00');
    assert.ok(Number.isFinite(Date.parse(result.body.openedAt)));
    const saved = (await pool.query('SELECT * FROM clients.account WHERE account_id=$1', [result.body.accountId])).rows[0];
    assert.equal(saved.created_by, AGENT_A);
    const audits = (await pool.query("SELECT * FROM clients.audit_log WHERE entity_id=$1 AND crud_action='Create'", [result.body.accountId])).rows;
    assert.equal(audits.length, 1);
    assert.equal(audits[0].agent_id, AGENT_A);
    assert.deepEqual(JSON.parse(audits[0].after_value), { entityType: 'Account', clientId: ids.Verified });
    const before = await counts();
    assert.deepEqual((await post(ids.Verified, key)).body, result.body);
    assert.equal((await post(ids.Verified, key, { ...payload, currency: 'USD' })).body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(await counts(), before);
    await pool.query('UPDATE clients.client SET assigned_agent_id=$1 WHERE client_id=$2', [AGENT_B, ids.Verified]);
    assert.equal((await post(ids.Verified, key)).status, 404);
    assert.equal((await call(`/api/clients/${ids.Verified}/accounts`)).status, 404);
    assert.ok((await call(`/api/clients/${ids.Verified}/accounts`, 'agentB')).body.items.some(a => a.accountId === result.body.accountId));
    await pool.query('UPDATE clients.client SET assigned_agent_id=$1 WHERE client_id=$2', [AGENT_A, ids.Verified]);
  });

  await t.test('concurrent retries create a single account and Create audit', async () => {
    const before = await counts(); const key = randomUUID();
    const results = await Promise.all([post(ids.Verified, key), post(ids.Verified, key)]);
    assert.ok(results.every(result => result.status === 201));
    assert.deepEqual(results[0].body, results[1].body);
    const after = await counts();
    assert.equal(Number(after.accounts), Number(before.accounts) + 1);
    assert.equal(Number(after.creates), Number(before.creates) + 1);
    assert.equal(Number(after.commands), Number(before.commands) + 1);
  });

  await t.test('audit/commit failures roll back; uncertain commits recover without another account', async () => {
    for (const mode of ['audit', 'commit', 'lost-commit']) {
      const before = await counts(); const key = randomUUID();
      failure = mode;
      assert.equal((await post(ids.Verified, key)).status, 503);
      failure = undefined;
      if (mode !== 'lost-commit') assert.deepEqual(await counts(), before);
      assert.equal((await post(ids.Verified, key)).status, 201);
      const after = await counts();
      assert.equal(Number(after.accounts), Number(before.accounts) + 1);
      assert.equal(Number(after.creates), Number(before.creates) + 1);
    }
  });

  await t.test('account lists are audited and audit failure prevents returning data', async () => {
    const path = `/api/clients/${ids.Verified}/accounts`;
    const before = (await pool.query("SELECT count(*) FROM clients.audit_log WHERE entity_id=$1 AND crud_action='Read'", [ids.Verified])).rows[0].count;
    const result = await call(path);
    assert.equal(result.status, 200);
    assert.ok(result.body.items.length > 0);
    assert.ok(result.body.items.every(account => account.clientId === ids.Verified));
    const after = (await pool.query("SELECT count(*) FROM clients.audit_log WHERE entity_id=$1 AND crud_action='Read'", [ids.Verified])).rows[0].count;
    assert.equal(Number(after), Number(before) + 1);
    failure = 'audit';
    const blocked = await call(path);
    failure = undefined;
    assert.equal(blocked.status, 500);
    assert.equal(blocked.body.items, undefined);
  });

  await t.test('account deletion and truncation are blocked for clients_svc', async () => {
    for (const sql of ['DELETE FROM clients.account', 'TRUNCATE clients.account']) {
      await assert.rejects(pool.query(sql), { code: 'P1001' });
    }
  });
});
