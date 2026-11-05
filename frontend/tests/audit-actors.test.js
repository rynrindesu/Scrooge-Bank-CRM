import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_SERVICES, listAllAudit, listServiceAudit, resolveAuditActors } from '../src/api/audit-logs.js';
import { actorLabel } from '../src/api/audit-view.js';

const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const actor = { userId: id, name: 'Pecky Tan', role: 'Admin' };

test('actor labels show names separately from roles, with explicit system and unknown fallbacks', () => {
    assert.equal(actorLabel({ agentId: id, actor }), 'Pecky Tan');
    assert.equal(actorLabel({ agentId: id, actor: { ...actor, role: 'Root Admin' } }), 'Pecky Tan');
    assert.equal(actorLabel({ agentId: id, actor: { name: 'Delroy Lim', role: 'Agent' } }), 'Delroy Lim');
    for (const agentId of ['system:ingestion', 'service:scoring', 'SYSTEM']) {
        assert.equal(actorLabel({ agentId, actor }), 'System');
    }
    assert.equal(actorLabel({ agentId: 'unknown:cognito' }), 'Cognito (user not identified)');
    assert.equal(actorLabel({ agentId: 'unknown:cognito', actor }), 'Cognito (user not identified)');
    for (const agentId of [id, 'unknown:aws-actor', 'unknown:auth', 'legacy-id', undefined]) {
        assert.equal(actorLabel({ agentId }), 'Unknown actor');
    }
    // The target/details must never be mistaken for the person performing the action.
    assert.equal(actorLabel({ agentId: id, afterValue: '{"name":"Target","role":"Admin"}' }), 'Unknown actor');
});

test('lookup deduplicates UUIDs across services and preserves recorded IDs and values', async () => {
    const items = [
        { agentId: id, entityId: 'another-person', service: 'users', afterValue: 'unchanged' },
        { agentId: id.toUpperCase(), service: 'clients' },
        { agentId: 'system:ingestion' }, { agentId: 'unknown:auth' },
    ];
    const calls = [];
    const resolved = await resolveAuditActors(items, { get: async (base, path) => {
        calls.push(path);
        assert.equal(new URLSearchParams(path.split('?')[1]).get('ids'), id);
        return { items: [actor] };
    } });
    assert.equal(calls.length, 1);
    assert.equal(actorLabel(resolved[0]), 'Pecky Tan');
    assert.equal(actorLabel(resolved[1]), 'Pecky Tan');
    assert.equal(resolved[1].agentId, id.toUpperCase());
    assert.equal(resolved[0].afterValue, 'unchanged');
    assert.equal(items[0].actor, undefined);
});

test('lookup caps batches at 100 and skips requests when there are no user IDs', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ agentId: `${String(i).padStart(8, '0')}-aaaa-aaaa-aaaa-aaaaaaaaaaaa` }));
    const sizes = [];
    const get = async (base, path) => {
        sizes.push(new URLSearchParams(path.split('?')[1]).get('ids').split(',').length);
        return { items: [] };
    };
    await resolveAuditActors(items, { get });
    await resolveAuditActors([{ agentId: 'system:auth' }], { get });
    assert.deepEqual(sizes, [100, 20]);
});

test('missing profiles and failed lookups preserve records; cancellation propagates', async () => {
    const items = [{ agentId: id, logId: 'record-1' }];
    for (const get of [async () => ({ items: [] }), async () => { throw new Error('offline'); }]) {
        const resolved = await resolveAuditActors(items, { get });
        assert.equal(resolved[0].logId, 'record-1');
        assert.equal(actorLabel(resolved[0]), 'Unknown actor');
    }
    const controller = new AbortController();
    await assert.rejects(resolveAuditActors(items, { signal: controller.signal, get: async () => {
        controller.abort();
        controller.signal.throwIfAborted();
    } }), { name: 'AbortError' });
});

test('single-service and combined pages resolve only their visible actors', async () => {
    let lookups = 0;
    const get = async (base, path) => {
        if (path.startsWith('/api/users/audit-actors?')) { lookups++; return { items: [actor] }; }
        const service = AUDIT_SERVICES.find(service => path.startsWith(`${service.path}?`));
        const query = new URLSearchParams(path.split('?')[1]);
        const page = Number(query.get('page'));
        const pageSize = Number(query.get('pageSize'));
        const rows = service.id === 'users' ? Array.from({ length: 32 }, (_, i) => ({
            logId: `user-${i}`, agentId: id, dateTime: new Date(Date.UTC(2026, 9, 25, 12) - i * 1000).toISOString(),
        })) : [];
        return { items: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalItems: rows.length };
    };
    const single = await listServiceAudit('users', {}, 2, { get });
    assert.equal(single.items.length, 7);
    assert.ok(single.items.every(item => actorLabel(item) === 'Pecky Tan'));
    assert.equal(single.page, 2);
    assert.equal(lookups, 1);
    const first = await listAllAudit({}, 1, { get });
    assert.equal(first.items.length, 25);
    assert.equal(lookups, 2, 'one lookup for the combined visible page');
    const next = await listAllAudit({}, 2, { get, previous: first });
    assert.equal(lookups, 3);
    assert.equal(next.page, 2);
    assert.equal(next.items.length, 7);
    assert.ok(next.items.every(item => actorLabel(item) === 'Pecky Tan'));
    assert.deepEqual([...first.items, ...next.items].map(item => item.logId),
        Array.from({ length: 32 }, (_, i) => `user-${i}`));
});
