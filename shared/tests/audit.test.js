'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { writeAudit, auditChanges } = require('../audit');

function fakeTx() {
  const calls = [];
  return { calls, query: async (text, params) => { calls.push({ text, params }); return { rows: [{ log_id: `log-${calls.length}` }] }; } };
}

test('writes one row with the standard columns', async () => {
  const tx = fakeTx();
  const id = await writeAudit(tx, { crudAction: 'Create', entityId: 'c1', afterValue: { email: 'a@b.com' }, agentId: 'u1' });
  assert.equal(id, 'log-1');
  assert.match(tx.calls[0].text, /INSERT INTO .*audit_log/);
  assert.deepEqual(tx.calls[0].params, ['Create', 'c1', null, null, '{"email":"a@b.com"}', 'u1']);
});

test('requires the transaction client', async () => {
  await assert.rejects(() => writeAudit(undefined, { crudAction: 'Create', entityId: 'c1', agentId: 'u1' }), /transaction client/);
});

test('validates the entry', async () => {
  const tx = fakeTx();
  await assert.rejects(() => writeAudit(tx, { crudAction: 'Upsert', entityId: 'c1', agentId: 'u1' }), /crudAction/);
  await assert.rejects(() => writeAudit(tx, { crudAction: 'Update', entityId: 'c1', agentId: 'u1' }), /attributeName is required/);
  await assert.rejects(() => writeAudit(tx, { crudAction: 'Create', entityId: 'c1' }), /agentId/);
  await assert.rejects(() => writeAudit(tx, { crudAction: 'Create', entityId: 'c1', attributeName: 'x', agentId: 'u1' }), /only set for Update/);
});

test('accepts empty entity IDs for Read entries while preserving other required-ID checks', async () => {
  const tx = fakeTx();
  await writeAudit(tx, { crudAction: 'Read', entityId: '', agentId: 'admin-1' });
  assert.deepEqual(tx.calls[0].params, ['Read', '', null, null, null, 'admin-1']);

  for (const crudAction of ['Create', 'Update', 'Delete']) {
    await assert.rejects(
      () => writeAudit(tx, { crudAction, entityId: '', attributeName: 'email', agentId: 'admin-1' }),
      /entityId is required/,
    );
  }
  for (const entityId of [undefined, null, false, 0]) {
    await assert.rejects(
      () => writeAudit(tx, { crudAction: 'Read', entityId, agentId: 'admin-1' }),
      /entityId is required/,
    );
  }
  assert.equal(tx.calls.length, 1);
});

test('refuses to audit passwords or tokens (STD-AUDIT-04)', async () => {
  await assert.rejects(
    () => writeAudit(fakeTx(), { crudAction: 'Update', entityId: 'u1', attributeName: 'passwordHash', beforeValue: 'x', afterValue: 'y', agentId: 'u1' }),
    /must never be audit-logged/,
  );
});

test('auditChanges writes only changed fields', async () => {
  const tx = fakeTx();
  const n = await auditChanges(tx, {
    entityId: 'c1', agentId: 'u1',
    before: { email: 'a@b.com', city: 'SG', phoneNumber: '91234567' },
    after: { email: 'new@b.com', city: 'SG', phoneNumber: '91234567' },
  });
  assert.equal(n, 1);
  assert.deepEqual(tx.calls[0].params, ['Update', 'c1', 'email', 'a@b.com', 'new@b.com', 'u1']);
});
