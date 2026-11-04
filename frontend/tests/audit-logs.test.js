import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT_SERVICES, listServiceAudit, listAllAudit } from '../src/api/audit-logs.js';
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
    const state = await listAllAudit({}, 1, { get: fake.get });
    assert.deepEqual(state.items.map(item => [item.service, item.logId]),
        [['documents', 'd1'], ['users', 'u2'], ['clients', 'c2'], ['users', 'u1'], ['clients', 'c1']]);
});

test('rows older than a service\'s unloaded pages are held back until their order is established', () => {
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

test('25-row combined pages retain every record when one service dominates the newest results', async () => {
    const many = Array.from({ length: 70 }, (_, i) => row(`u${i}`, new Date(Date.UTC(2026, 9, 25, 12) - i * 1000).toISOString()));
    const fake = fakeServices({ users: { rows: many }, clients: { rows: [row('c1', '2026-10-24T00:00:00.000Z')] } });
    const first = await listAllAudit({}, 1, { get: fake.get });
    assert.equal(fake.calls.length, 6);
    assert.equal(first.pageSize, 25);
    assert.equal(first.totalItems, 71);
    assert.deepEqual(first.items.map(item => item.logId), many.slice(0, 25).map(item => item.logId));
    fake.calls.length = 0;
    const second = await listAllAudit({}, 2, { previous: first, get: fake.get });
    assert.deepEqual(fake.servicesCalled(), ['users']);
    assert.match(fake.calls[0], /[?&]page=2(&|$)/);
    assert.equal(second.items.length, 25);
    assert.deepEqual(second.items.map(item => item.logId), many.slice(25, 50).map(item => item.logId));
    assert.equal(second.services.clients.items.length, 1);
    const third = await listAllAudit({}, 3, { previous: second, get: fake.get });
    assert.equal(third.items.length, 21);
    assert.deepEqual(third.items.map(item => item.logId), [...many.slice(50).map(item => item.logId), 'c1']);
    fake.calls.length = 0;
    const back = await listAllAudit({}, 1, { previous: third, get: fake.get });
    assert.deepEqual(back.items, first.items);
    assert.equal(fake.calls.length, 0, 'backward navigation uses the loaded buffer');
});

test('one failing service is marked unavailable while the others still return', async () => {
    const down = Object.assign(new Error('unavailable'), { status: 503 });
    const fake = fakeServices({ users: { rows: [row('u1', '2026-10-25T10:00:00.000Z')] }, transactions: down });
    const state = await listAllAudit({}, 1, { get: fake.get });
    assert.equal(state.services.transactions.failed, true);
    assert.equal(state.services.transactions.error, down);
    assert.equal(state.services.users.failed, false);
    assert.deepEqual(state.items.map(item => item.logId), ['u1']);
    assert.equal(state.totalItems, 1);
    // A failed service is not asked again while navigating; Refresh starts over.
    fake.calls.length = 0;
    await listAllAudit({}, 1, { previous: state, get: fake.get });
    assert.equal(fake.calls.length, 0);
});

test('each filter is sent to every service with the shared parameter name', async () => {
    const fake = fakeServices();
    await listAllAudit({ crudAction: 'Update', agentId: 'agent-1', entityId: 'client-1', attributeName: 'status',
        from: '2026-10-01', to: '2026-10-02', includeAuditReads: true, includeListReads: true }, 1, { get: fake.get });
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
        assert.equal(query.get('pageSize'), '25');
    }
});

test('a single service uses page-based paging and tags its rows', async () => {
    const rows = Array.from({ length: 55 }, (_, i) => row(`c${i}`, '2026-10-25T10:00:00.000Z'));
    const fake = fakeServices({ clients: { rows } });
    const result = await listServiceAudit('clients', { crudAction: 'Read' }, 3, { get: fake.get });
    assert.deepEqual(fake.servicesCalled(), ['clients']);
    assert.equal(fake.calls[0], '/api/admin/clients/audit-logs?page=3&pageSize=25&crudAction=Read&includeListReads=false');
    assert.deepEqual({ page: result.page, pageSize: result.pageSize, totalItems: result.totalItems }, { page: 3, pageSize: 25, totalItems: 55 });
    assert.equal(result.items.length, 5);
    assert.ok(result.items.every(item => item.service === 'clients'));
});

test('interleaved services produce full globally ordered pages, including direct page requests', async () => {
    const expected = Array.from({ length: 133 }, (_, i) => row(`rank-${i}`, new Date(Date.UTC(2026, 9, 25, 12) - i * 1000).toISOString()));
    const sources = Object.fromEntries(AUDIT_SERVICES.map((service, index) => [service.id, {
        rows: expected.filter((_, rank) => rank % AUDIT_SERVICES.length === index),
    }]));
    const fake = fakeServices(sources);
    let previous;
    const seen = [];
    for (let page = 1; page <= 6; page++) {
        previous = await listAllAudit({}, page, { previous, get: fake.get });
        assert.equal(previous.page, page);
        assert.equal(previous.totalItems, 133);
        assert.deepEqual(previous.items.map(item => item.logId), expected.slice((page - 1) * 25, page * 25).map(item => item.logId));
        seen.push(...previous.items.map(item => item.logId));
    }
    assert.equal(new Set(seen).size, 133);
    const direct = await listAllAudit({}, 4, { get: fake.get });
    assert.deepEqual(direct.items.map(item => item.logId), expected.slice(75, 100).map(item => item.logId));
});

test('empty results and out-of-range combined pages have a valid page number', async () => {
    const empty = await listAllAudit({}, 4, { get: fakeServices().get });
    assert.equal(empty.page, 1);
    assert.equal(empty.totalItems, 0);
    assert.deepEqual(empty.items, []);
    const fake = fakeServices({ users: { rows: [row('u1', '2026-10-25T10:00:00.000Z')] } });
    const last = await listAllAudit({}, 4, { get: fake.get });
    assert.equal(last.page, 1);
    assert.deepEqual(last.items.map(item => item.logId), ['u1']);
    for (const page of [0, -1, 1.2, NaN]) await assert.rejects(listAllAudit({}, page, { get: fake.get }), RangeError);
});

test('changing filters starts a fresh buffer and cancellation stops pagination', async () => {
    const fake = fakeServices({ users: { rows: [row('u1', '2026-10-25T10:00:00.000Z')] } });
    const first = await listAllAudit({}, 1, { get: fake.get });
    fake.calls.length = 0;
    await listAllAudit({ crudAction: 'Create' }, 1, { previous: first, get: fake.get });
    assert.equal(fake.calls.length, 6);
    assert.ok(fake.calls.every(path => path.includes('crudAction=Create')));
    const controller = new AbortController();
    await assert.rejects(listAllAudit({}, 1, { signal: controller.signal, get: async () => {
        controller.abort();
        return { items: [], page: 1, pageSize: 25, totalItems: 0 };
    } }), { name: 'AbortError' });
});

test('a service failing mid-pagination retains its buffered records and an accurate partial total', async () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`u${i}`, new Date(Date.UTC(2026, 9, 25, 12) - i * 1000).toISOString()));
    const source = { users: { rows: many } };
    const fake = fakeServices(source);
    const first = await listAllAudit({}, 1, { get: fake.get });
    source.users = new Error('unavailable');
    const next = await listAllAudit({}, 2, { previous: first, get: fake.get });
    assert.equal(next.services.users.failed, true);
    assert.equal(next.totalItems, 25);
    assert.equal(next.page, 1);
    assert.deepEqual(next.items, first.items);
});
