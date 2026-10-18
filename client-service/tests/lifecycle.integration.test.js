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

test('account closure against PostgreSQL with a mocked transaction-service', { skip }, async t => {
  const shared = require('@crm/shared');
  process.env.TRANSACTION_SERVICE_URL = 'http://transactions.test';
  const { pool, db } = connect(t);
  let summary = { netFlow: '-250.00', pendingCount: 0 };
  let down = false;
  const callService = async (url, { body }) => {
    if (down) throw new shared.AppError('DEPENDENCY_UNAVAILABLE');
    return { data: { items: body.accountIds.map(accountId => ({ accountId, ...summary })), asOf: '2026-10-16T15:59:59Z' } };
  };
  const call = await serve(t, createApp({ ...auth, db, callService }));
  const clientId = await seedClient(pool, AGENT_A, `close-${Date.now()}@example.test`);
  const opened = await call(`/api/clients/${clientId}/accounts`, 'agentA', 'POST', {
    headers: { ...json, 'Idempotency-Key': require('node:crypto').randomUUID() },
    body: JSON.stringify({ type: 'Savings', currency: 'SGD', branchId: 'BR-1', initialDeposit: '250' })
  });
  assert.equal(opened.status, 201);
  const accountId = opened.body.accountId;
  const close = reason => call(`/api/accounts/${accountId}/close`, 'agentA', 'PUT', { headers: json, body: JSON.stringify({ reason }) });
  const status = async () => (await pool.query('SELECT status, closure_reason FROM clients.account WHERE account_id=$1', [accountId])).rows[0];

  const listed = await call(`/api/clients/${clientId}/accounts`);
  assert.equal(listed.body.items[0].balance, '0.00');
  assert.equal(listed.body.items[0].initialDeposit, '250.00');

  summary = { netFlow: '-249.99', pendingCount: 0 };
  assert.equal((await close('Too early')).status, 409);
  summary = { netFlow: '-250.00', pendingCount: 2 };
  assert.equal((await close('Pending')).status, 409);
  down = true;
  assert.equal((await close('Unchecked')).status, 503);
  assert.deepEqual(await status(), { status: 'Active', closure_reason: null });

  down = false;
  summary = { netFlow: '-250.00', pendingCount: 0 };
  const closed = await close('Client request');
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'Closed');
  assert.deepEqual(await status(), { status: 'Closed', closure_reason: 'Client request' });
  const audits = (await pool.query(`SELECT attribute_name, before_value, after_value FROM clients.audit_log
    WHERE entity_id=$1 AND crud_action='Update' ORDER BY attribute_name`, [accountId])).rows;
  assert.deepEqual(audits.map(row => [row.attribute_name, JSON.parse(row.after_value)]), [
    ['accountStatus', { entityType: 'Account', clientId, value: 'Closed' }],
    ['closureReason', { entityType: 'Account', clientId, value: 'Client request' }]
  ]);
  assert.equal((await close('Again')).status, 409);
  assert.equal((await call(`/api/accounts/${accountId}/close`, 'agentB', 'PUT', { headers: json, body: '{"reason":"x"}' })).status, 404);
});

test('admin client list and profile against PostgreSQL', { skip }, async t => {
  const { pool, db } = connect(t);
  const call = await serve(t, createApp({ ...auth, db }));
  const suffix = Date.now();
  const mine = await seedClient(pool, AGENT_A, `admin-a-${suffix}@example.test`);
  const theirs = await seedClient(pool, AGENT_B, `admin-b-${suffix}@example.test`);
  await pool.query("UPDATE clients.client SET status='Deactivated', deactivation_reason='Admin test' WHERE client_id=$1", [theirs]);
  const counts = (await pool.query(`SELECT count(*) AS total, count(*) FILTER (WHERE status = 'Deactivated') AS deactivated
    FROM clients.client`)).rows[0];

  const all = await call('/api/admin/clients?pageSize=100', 'admin');
  assert.equal(all.status, 200);
  assert.equal(all.body.totalItems, Number(counts.total));
  assert.ok([mine, theirs].every(id => all.body.items.some(item => item.clientId === id)));
  const deactivated = await call('/api/admin/clients?status=Deactivated&pageSize=100', 'admin');
  assert.equal(deactivated.body.totalItems, Number(counts.deactivated));
  assert.ok(deactivated.body.items.every(item => item.status === 'Deactivated'));
  assert.ok(deactivated.body.items.some(item => item.clientId === theirs));

  const profile = await call(`/api/clients/${theirs}`, 'admin');
  assert.equal(profile.status, 200);
  assert.equal(profile.body.deactivationReason, 'Admin test');
  const accounts = await call(`/api/clients/${theirs}/accounts`, 'admin');
  assert.equal(accounts.status, 200);
  assert.deepEqual(accounts.body.items, []);
});
