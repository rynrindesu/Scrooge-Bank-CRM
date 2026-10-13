'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');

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
    assert.equal(result.body.limit, 20);
    assert.deepEqual(result.body.items.map(x => x.clientId), ids.slice(0, 2).sort().reverse());
    assert.equal(result.body.hasMore, false);
    for (const item of result.body.items) {
      assert.equal(item.assignedAgentId, AGENT_A);
      assert.equal(item.identityNumber, undefined);
      assert.equal(item.annualIncomeBracket, undefined);
    }
    const first = (await call('/api/clients?limit=1')).body;
    const second = (await call('/api/clients?limit=1&offset=1')).body;
    assert.equal(first.hasMore, true);
    assert.equal(second.hasMore, false);
    assert.notEqual(first.items[0].clientId, second.items[0].clientId);
    assert.deepEqual((await call('/api/clients?offset=100')).body.items, []);
    assert.deepEqual((await call('/api/clients', 'agentB')).body.items.map(x => x.clientId), [ids[2]]);
  });

  await t.test('authorised profile is audited and preserves date-only/nullable fields', async () => {
    const result = await call(`/api/clients/${ids[0]}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.dateOfBirth, '1990-01-02');
    assert.equal(result.body.firstName, null);
    assert.equal(result.body.nationality, null);
    const { rows } = await pool.query('SELECT * FROM clients.audit_log');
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
