'use strict';

const { createHash } = require('node:crypto');
const shared = require('@crm/shared');
const { invalid } = require('./client-input');

const ACCOUNT_COLUMNS = `account_id AS "accountId", client_id AS "clientId",
  account_type AS "type", currency, branch_id AS "branchId", status, opened_at AS "openedAt"`;

function validateAccountInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('payload', 'Account details are required.');
  for (const field of Object.keys(raw)) {
    if (!['type', 'currency', 'branchId'].includes(field)) invalid(field, 'This field is not accepted.');
  }
  if (!['Savings', 'Checking', 'Business'].includes(raw.type)) invalid('type', 'Choose Savings, Checking or Business.');
  if (!['SGD', 'USD', 'EUR', 'GBP'].includes(raw.currency)) invalid('currency', 'Choose SGD, USD, EUR or GBP.');
  const branchId = typeof raw.branchId === 'string' ? raw.branchId.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9-]{0,31}$/.test(branchId)) invalid('branchId', 'Enter 1–32 letters, digits or hyphens, starting with a letter or digit.');
  return { type: raw.type, currency: raw.currency, branchId };
}

async function assignedClient(tx, clientId, agentId) {
  const { rows } = await tx.query(`SELECT status, verification_status FROM clients.client
    WHERE client_id=$1 AND assigned_agent_id=$2 FOR SHARE`, [clientId, agentId]);
  if (!rows[0]) throw new shared.AppError('NOT_FOUND', 'Client not found');
  return rows[0];
}

function createAccounts(db = shared) {
  async function create({ clientId, agentId, input, idempotencyKey }) {
    // Route includes the client so a retry key is scoped to both actor and client.
    const route = `POST /api/clients/${clientId}/accounts`;
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    try {
      return await db.withTransaction(async tx => {
        await tx.query("SET LOCAL lock_timeout = '5s'");
        await tx.query("SET LOCAL statement_timeout = '20s'");
        const claim = await tx.query(`INSERT INTO clients.command_result
          (actor_id, route, key_value, request_hash) VALUES ($1,$2,$3,$4)
          ON CONFLICT (actor_id, route, key_value) DO NOTHING RETURNING key_value`,
        [agentId, route, idempotencyKey, hash]);
        // Recheck ownership even when returning an already committed result.
        const client = await assignedClient(tx, clientId, agentId);
        if (!claim.rowCount) {
          const { rows } = await tx.query(`SELECT request_hash, response_body FROM clients.command_result
            WHERE actor_id=$1 AND route=$2 AND key_value=$3`, [agentId, route, idempotencyKey]);
          const previous = rows[0];
          if (previous?.request_hash !== hash) throw new shared.AppError('IDEMPOTENCY_CONFLICT', 'This submission key was used with different account details.');
          if (!previous.response_body) throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'Account creation is still being processed. Retry the same submission.');
          await shared.writeAudit(tx, { crudAction: 'Read', entityId: previous.response_body.accountId, agentId });
          return previous.response_body;
        }
        if (client.status !== 'Active') throw new shared.AppError('INVALID_STATE', 'Accounts cannot be opened for a deactivated client.');
        if (client.verification_status !== 'Verified') throw new shared.AppError('INVALID_STATE', 'Verify the client before opening an account.');

        const { rows } = await tx.query(`INSERT INTO clients.account
          (client_id, account_type, currency, branch_id, created_by) VALUES ($1,$2,$3,$4,$5)
          RETURNING ${ACCOUNT_COLUMNS}`, [clientId, input.type, input.currency, input.branchId, agentId]);
        // Normalize dates before saving so first responses and retries are identical.
        const account = { ...rows[0], openedAt: new Date(rows[0].openedAt).toISOString() };
        await shared.writeAudit(tx, { crudAction: 'Create', entityId: account.accountId, agentId,
          afterValue: { entityType: 'Account', clientId } });
        await tx.query(`UPDATE clients.command_result SET response_status=201, response_body=$4
          WHERE actor_id=$1 AND route=$2 AND key_value=$3`, [agentId, route, idempotencyKey, account]);
        return account;
      });
    } catch (error) {
      if (error instanceof shared.AppError) throw error;
      throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'Account creation could not be confirmed. Retry the same submission.');
    }
  }

  async function list({ clientId, agentId }) {
    return db.withTransaction(async tx => {
      await assignedClient(tx, clientId, agentId);
      const { rows } = await tx.query(`SELECT ${ACCOUNT_COLUMNS} FROM clients.account
        WHERE client_id=$1 ORDER BY opened_at DESC, account_id DESC`, [clientId]);
      await shared.writeAudit(tx, { crudAction: 'Read', entityId: clientId, agentId,
        afterValue: { entityType: 'AccountList' } });
      return { items: rows };
    });
  }
  return { create, list };
}

module.exports = { createAccounts, validateAccountInput };
