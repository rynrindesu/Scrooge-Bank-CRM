'use strict';
/**
 * IDT-125 audit trail SQL against real Postgres, as documents_svc (which may only
 * INSERT and SELECT on audit_log). Run with: npm run test:integration
 * Each test filters on its own fresh IDs, so tests don't see each other's rows.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const shared = require('@crm/shared');
const { createAuditLogs, auditLogsQuery } = require('../../src/audit-logs');

const auditLogs = createAuditLogs(shared);
const admin = { userId: randomUUID(), role: 'Admin' };
const list = (query) => auditLogs.list(admin, auditLogsQuery(query));

/** Writes `count` Update entries for `entityId`, all in one transaction (so one shared date_time). */
async function writeEntries(entityId, agentId, count) {
  await shared.withTransaction(async (tx) => {
    for (let i = 0; i < count; i += 1)
      await shared.writeAudit(tx, { crudAction: 'Update', entityId, attributeName: 'status', afterValue: `step-${i}`, agentId });
  });
}

test.after(() => shared.closePool());

test('cursor paging walks every entry once, even when they share a timestamp', async () => {
  const jobId = randomUUID();
  await writeEntries(jobId, randomUUID(), 5);

  const seen = [];
  let cursor;
  do {
    const page = await list({ targetId: jobId, pageSize: '2', ...(cursor && { cursor }) });
    assert.ok(page.items.length <= 2);
    seen.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  assert.equal(seen.length, 5);
  assert.equal(new Set(seen.map((e) => e.logId)).size, 5);
  assert.deepEqual([...new Set(seen.map((e) => e.afterValue))].sort(), ['step-0', 'step-1', 'step-2', 'step-3', 'step-4']);
  assert.ok(seen.every((e) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(e.timestamp)));
});

test('newest first, filtered by actor, action and time window', async () => {
  const jobId = randomUUID();
  const actor = randomUUID();
  await writeEntries(jobId, actor, 1);
  await writeEntries(jobId, randomUUID(), 1);
  await writeEntries(jobId, actor, 1);

  const mine = await list({ targetId: jobId, actorId: actor });
  assert.equal(mine.items.length, 2);
  assert.ok(mine.items[0].timestamp >= mine.items[1].timestamp);
  assert.ok(mine.items.every((e) => e.actorId === actor && e.action === 'Update'));

  assert.equal((await list({ targetId: jobId, action: 'Create' })).items.length, 0);
  assert.equal((await list({ targetId: jobId, to: '2000-01-01T00:00:00Z' })).items.length, 0);
  assert.equal((await list({ targetId: jobId, from: '2000-01-01T00:00:00Z' })).items.length, 3);
});

test('viewing the trail writes a Read entry that is itself listed', async () => {
  const viewer = { userId: randomUUID(), role: 'Admin' };
  await auditLogs.list(viewer, auditLogsQuery({ targetId: randomUUID() }));

  const { items } = await list({ actorId: viewer.userId });
  assert.equal(items.length, 1);
  assert.equal(items[0].action, 'Read');
  assert.equal(items[0].targetId, 'audit:list');
  assert.deepEqual(JSON.parse(items[0].afterValue), { event: 'AUDIT_VIEWED', recordsReturned: 0 });
});
