import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_SERVICES, listServiceAudit, listAllAudit, anyHasMore } from '../src/api/audit-logs.js';
import { mergeAuditRows } from '../src/api/audit-view.js';

const row = (logId, dateTime) => ({ logId, crudAction: 'Update', entityId: 'e', attributeName: null,
    beforeValue: null, afterValue: null, agentId: 'a', dateTime });

// A stand-in for authenticatedGet: answers per service path, records every call.
function fakeServices(pages = {}) {
    const calls = [];
    const get = async (base, path) => {
        calls.push(path);
        const service = AUDIT_SERVICES.find(item => path.startsWith(`${item.path}?`));
        const query = new URLSearchParams(path.split('?')[1]);
        const answer = pages[service.id];
        if (answer instanceof Error) throw answer;
        const page = Number(query.get('page'));
        const all = answer?.rows ?? [];
        const pageSize = Number(query.get('pageSize'));
        return { items: all.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalItems: all.length };
    };
    return { calls, get, servicesCalled: () => calls.map(path => AUDIT_SERVICES.find(item => path.startsWith(item.path)).id) };
}

test('all six services are listed with the agreed endpoints', () => {
    assert.deepEqual(AUDIT_SERVICES.map(item => [item.id, item.path]), [
        ['users', '/api/users/audit-logs'],
        ['clients', '/api/admin/clients/audit-logs'],
        ['transactions', '/api/admin/transactions/audit-logs'],
        ['scoring', '/api/scoring/audit-logs'],
        ['interactions', '/api/admin/interactions/audit-logs'],
        ['documents', '/api/onboarding/audit-logs']
    ]);
});

test('merging sorts across services newest first, then by logId descending', async () => {
    const fake = fakeServices({
        users: { rows: [row('u2', '2026-10-25T10:00:00.000Z'), row('u1', '2026-10-25T08:00:00.000Z')] },
        clients: { rows: [row('c2', '2026-10-25T09:00:00.000Z'), row('c1', '2026-10-25T08:00:00.000Z')] },
        documents: { rows: [row('d1', '2026-10-25T11:00:00.000Z')] }
    });
    const state = await listAllAudit({}, { get: fake.get });
    assert.deepEqual(mergeAuditRows(state).map(item => [item.service, item.logId]),
        [['documents', 'd1'], ['users', 'u2'], ['clients', 'c2'], ['users', 'u1'], ['clients', 'c1']]);
});

test('rows older than a service\'s unloaded pages are held back until Load more', () => {
    const state = { services: {
        users: { page: 1, pageSize: 2, totalItems: 3, failed: false,
            items: [row('u3', '2026-10-25T10:00:00.000Z'), row('u2', '2026-10-25T09:00:00.000Z')].map(item => ({ ...item, service: 'users' })) },
        clients: { page: 1, pageSize: 20, totalItems: 1, failed: false,
            items: [row('c1', '2026-10-25T08:00:00.000Z')].map(item => ({ ...item, service: 'clients' })) }
    } };
    // users' third row may be newer than c1, so c1 waits.
    assert.deepEqual(mergeAuditRows(state).map(item => item.logId), ['u3', 'u2']);
    state.services.users = { ...state.services.users, page: 2,
        items: [...state.services.users.items, { ...row('u1', '2026-10-25T07:00:00.000Z'), service: 'users' }] };
    assert.deepEqual(mergeAuditRows(state).map(item => item.logId), ['u3', 'u2', 'c1', 'u1']);
});

test('"Load more" only calls services that have more, and keeps the rows already loaded', async () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`u${String(i).padStart(2, '0')}`, `2026-10-25T10:${String(59 - i).padStart(2, '0')}:00.000Z`));
    const fake = fakeServices({ users: { rows: many }, clients: { rows: [row('c1', '2026-10-24T00:00:00.000Z')] } });
    const first = await listAllAudit({}, { get: fake.get });
    assert.equal(fake.calls.length, 6);
    assert.equal(anyHasMore(first), true);
    fake.calls.length = 0;
    const second = await listAllAudit({}, { previous: first, get: fake.get });
    assert.deepEqual(fake.servicesCalled(), ['users']);
    assert.match(fake.calls[0], /[?&]page=2(&|$)/);
    assert.equal(second.services.users.items.length, 25);
    assert.equal(second.services.clients.items.length, 1);
    assert.equal(anyHasMore(second), false);
});

test('one failing service is marked unavailable while the others still return', async () => {
    const down = Object.assign(new Error('unavailable'), { status: 503 });
    const fake = fakeServices({ users: { rows: [row('u1', '2026-10-25T10:00:00.000Z')] }, transactions: down });
    const state = await listAllAudit({}, { get: fake.get });
    assert.equal(state.services.transactions.failed, true);
    assert.equal(state.services.transactions.error, down);
    assert.equal(state.services.users.failed, false);
    assert.deepEqual(mergeAuditRows(state).map(item => item.logId), ['u1']);
    // A failed service is not asked again on Load more; Refresh starts over.
    fake.calls.length = 0;
    await listAllAudit({}, { previous: state, get: fake.get });
    assert.equal(fake.calls.length, 0);
});

test('each filter is sent to every service with the shared parameter name', async () => {
    const fake = fakeServices();
    await listAllAudit({ crudAction: 'Update', agentId: 'agent-1', entityId: 'client-1', attributeName: 'status',
        from: '2026-10-01', to: '2026-10-02', includeAuditReads: true, includeListReads: true }, { get: fake.get });
    assert.deepEqual(fake.servicesCalled(), AUDIT_SERVICES.map(item => item.id));
    for (const path of fake.calls) {
        const query = new URLSearchParams(path.split('?')[1]);
        assert.equal(query.get('crudAction'), 'Update');
        assert.equal(query.get('agentId'), 'agent-1');
        assert.equal(query.get('entityId'), 'client-1');
        assert.equal(query.get('attributeName'), 'status');
        assert.equal(query.get('from'), new Date('2026-10-01T00:00:00').toISOString());
        assert.match(query.get('to'), /\.999999Z$/);
        assert.equal(query.get('includeAuditReads'), 'true');
        assert.equal(query.get('includeListReads'), 'true');
        assert.equal(query.get('page'), '1');
        assert.equal(query.get('pageSize'), '20');
    }
});

test('a single service uses page-based paging and tags its rows', async () => {
    const rows = Array.from({ length: 45 }, (_, i) => row(`c${i}`, '2026-10-25T10:00:00.000Z'));
    const fake = fakeServices({ clients: { rows } });
    const result = await listServiceAudit('clients', { crudAction: 'Read' }, 3, { get: fake.get });
    assert.deepEqual(fake.servicesCalled(), ['clients']);
    assert.equal(fake.calls[0], '/api/admin/clients/audit-logs?page=3&pageSize=20&crudAction=Read&includeListReads=false');
    assert.deepEqual({ page: result.page, pageSize: result.pageSize, totalItems: result.totalItems }, { page: 3, pageSize: 20, totalItems: 45 });
    assert.equal(result.items.length, 5);
    assert.ok(result.items.every(item => item.service === 'clients'));
});
