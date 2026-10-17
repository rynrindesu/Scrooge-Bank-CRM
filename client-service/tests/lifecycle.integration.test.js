'use strict';

process.env.COGNITO_SERVICE_CLIENT_IDS = 'test-internal';
process.env.DB_SCHEMA = 'clients';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createApp } = require('../src/app');
const { AGENT_A, AGENT_B, auth, serve } = require('./helpers');

// Same disposable-database rule as clients.integration.test.js; never a project or Aurora database.
const socket = process.env.CLIENT_TEST_SOCKET;
const skip = !socket && 'Set CLIENT_TEST_SOCKET to a disposable, migrated PostgreSQL instance';
const json = { 'Content-Type': 'application/json' };

function connect(t) {
  assert.match(socket, /^\/(?:private\/)?tmp\/crm-client-api\.[^/]+$/);
  const pool = new Pool({ host: socket, port: 55440, database: 'clients_api_test', user: 'clients_svc',
    max: 3, options: '-c search_path=clients' });
  t.after(() => pool.end());
  const db = {
    query: (sql, params) => pool.query(sql, params),
    withTransaction: async fn => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await fn({ query: (sql, params) => connection.query(sql, params) });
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
  return { pool, db };
}

let phone = 6580000000 + Math.floor(Math.random() * 9000000);
async function seedClient(pool, agentId, email) {
  phone += 1;
  const { rows } = await pool.query(`INSERT INTO clients.client (
      assigned_agent_id, created_by, full_name, identity_type, identity_number,
      date_of_birth, gender, email, phone_number, address, city, state, country,
      postal_code, employment_status, source_of_income, annual_income_bracket, verification_status
    ) VALUES ($1,$1,'Lifecycle Client','NRIC','S1234567D','1990-01-02','Female',$2,$3,
      '123 Test Road','Singapore','Singapore','Singapore','123456','Student',
      'Family Support','Below SGD 30,000','Verified') RETURNING client_id`,
  [agentId, email, `+${phone}`]);
  return rows[0].client_id;
}

const audits = (pool, clientId) => pool.query(
  `SELECT crud_action, attribute_name, before_value, after_value, agent_id
   FROM clients.audit_log WHERE entity_id = $1 ORDER BY date_time, attribute_name`, [clientId]
).then(result => result.rows);

test('client update and deactivation against PostgreSQL as clients_svc', { skip }, async t => {
  const { pool, db } = connect(t);
  const call = await serve(t, createApp({ ...auth, db }));
  const suffix = Date.now();
  const clientId = await seedClient(pool, AGENT_A, `life-${suffix}@example.test`);
  const otherId = await seedClient(pool, AGENT_A, `life-other-${suffix}@example.test`);
  await seedClient(pool, AGENT_B, `life-b-${suffix}@example.test`);

  const updated = await call(`/api/clients/${clientId}`, 'agentA', 'PUT', { headers: json,
    body: JSON.stringify({ email: `Changed-${suffix}@Example.test`, employmentStatus: 'Employed',
      occupation: 'Engineer', employerName: 'Example Pte Ltd' }) });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.email, `changed-${suffix}@example.test`);
  assert.ok(new Date(updated.body.updatedAt) > new Date(updated.body.createdAt));
  assert.deepEqual((await audits(pool, clientId)).map(row => [row.attribute_name, row.before_value, row.after_value]), [
    ['email', 'l***@example.test', 'c***@example.test'],
    ['employerName', null, 'Example Pte Ltd'],
    ['employmentStatus', 'Student', 'Employed'],
    ['occupation', null, 'Engineer']
  ]);

  // The real case-insensitive unique index produces the creation DUPLICATE message.
  const clash = await call(`/api/clients/${otherId}`, 'agentA', 'PUT', { headers: json,
    body: JSON.stringify({ email: `CHANGED-${suffix}@example.test` }) });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.message, 'A client already uses this email address or phone number.');
  assert.equal((await audits(pool, otherId)).length, 0);

  const before = (await call('/api/clients?pageSize=100')).body.totalItems;
  const deactivated = await call(`/api/clients/${clientId}/deactivate`, 'agentA', 'PUT', { headers: json,
    body: JSON.stringify({ reason: 'Client moved overseas' }) });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.status, 'Deactivated');
  assert.equal(deactivated.body.deactivationReason, 'Client moved overseas');
  const rows = await audits(pool, clientId);
  assert.deepEqual(rows.slice(-2).map(row => [row.attribute_name, row.before_value, row.after_value, row.agent_id]), [
    ['deactivationReason', null, 'Client moved overseas', AGENT_A],
    ['status', 'Active', 'Deactivated', AGENT_A]
  ]);
  const after = await call('/api/clients?pageSize=100');
  assert.equal(after.body.totalItems, before - 1);
  assert.ok(!after.body.items.some(client => client.clientId === clientId));
  // Retained, not deleted.
  assert.equal((await pool.query('SELECT status FROM clients.client WHERE client_id=$1', [clientId])).rows[0].status, 'Deactivated');

  assert.equal((await call(`/api/clients/${clientId}/deactivate`, 'agentA', 'PUT', { headers: json,
    body: JSON.stringify({ reason: 'Again' }) })).status, 409);
  assert.equal((await call(`/api/clients/${clientId}`, 'agentA', 'PUT', { headers: json,
    body: JSON.stringify({ city: 'Jurong' }) })).status, 409);
  assert.equal((await call(`/api/clients/${otherId}/deactivate`, 'agentB', 'PUT', { headers: json,
    body: JSON.stringify({ reason: 'Not mine' }) })).status, 404);
});
