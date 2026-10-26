import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allPages, canRecalculate, createRiskController } from '../src/risk-controller.js';

const OLD = '2026-10-24T00:00:00Z';
const NEW = '2026-10-25T00:00:00Z';
const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
function fakeClock() {
    let time = 0;
    let id = 0;
    const timers = new Map();
    return {
        now: () => time,
        setTimeout(fn, ms) { timers.set(++id, { fn, at: time + ms }); return id; },
        clearTimeout(key) { timers.delete(key); },
        async advance(ms) {
            const target = time + ms;
            for (;;) {
                await settle();
                const next = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                time = next[1].at;
                timers.delete(next[0]);
                next[1].fn();
            }
            time = target;
            await settle();
        },
        get pending() { return timers.size; },
    };
}
function fixture(role = 'admin', count = 2) {
    const clock = fakeClock();
    const visibility = new EventTarget();
    visibility.hidden = false;
    const clients = Array.from({ length: count }, (_, i) => ({ clientId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`,
        fullName: `Real client ${i}`, assignedAgentId: 'agent-uuid', status: 'Active' }));
    let scores = clients.map(client => ({ clientId: client.clientId, assignedAgentId: client.assignedAgentId,
        riskScore: 0.86, riskLevel: 'High', calculatedAt: OLD, reasons: [], suggestedActions: [] }));
    const calls = [];
    const page = (items, options) => ({ items: items.slice((options.page - 1) * options.pageSize, options.page * options.pageSize),
        page: options.page, pageSize: options.pageSize, totalItems: items.length });
    const list = (name, getItems) => async options => {
        calls.push({ name, at: clock.now(), options });
        return page(getItems(), options);
    };
    const api = {
        listAdminScores: list('admin scores', () => scores),
        listAgentScores: (id, options) => { calls.push({ name: 'agent scope', id }); return list('agent scores', () => scores)(options); },
        async getClientScore(id, options) {
            calls.push({ name: 'single score', id, at: clock.now(), options });
            const score = scores.find(item => item.clientId === id);
            if (!score) throw Object.assign(new Error('not scored'), { status: 404 });
            return score;
        },
        async recalculateAll(options) { calls.push({ name: 'queue all', options }); return { status: 'queued' }; },
        async recalculateClient(id, options) { calls.push({ name: 'queue single', id, options }); return { status: 'queued' }; },
    };
    const clientApi = { listAdminClients: list('admin clients', () => clients), listClients: list('agent clients', () => clients) };
    let changes = 0;
    const controller = createRiskController({ actor: { id: 'agent-uuid', role }, api, clientApi,
        clock, visibility, onChange: () => { changes += 1; } });
    return { controller, api, clients, calls, clock, visibility,
        get changes() { return changes; },
        setScores: next => { scores = next; },
        update(id) { scores = scores.map(score => score.clientId === id ? { ...score, calculatedAt: NEW } : score); },
        setHidden(hidden) { visibility.hidden = hidden; visibility.dispatchEvent(new Event('visibilitychange')); },
    };
}

test('initial loading follows every page, uses real UUID clients, and never starts idle polling', async () => {
    const f = fixture('admin', 101);
    await f.controller.refresh();
    assert.equal(f.controller.getSnapshot().clients.length, 101);
    assert.equal(f.controller.getSnapshot().scores.length, 101);
    assert.deepEqual(f.calls.filter(call => call.name === 'admin scores').map(call => call.options.page), [1, 2]);
    assert.equal(f.calls.find(call => call.name === 'admin clients').options.status, 'Active');
    await f.clock.advance(180000);
    assert.equal(f.clock.pending, 0);
    assert.equal(f.calls.length, 4);
    f.controller.dispose();
});

test('agents use only their own lists and cannot trigger either recalculation', async () => {
    const f = fixture('agent');
    await f.controller.refresh();
    await f.controller.queue();
    await f.controller.queue(f.clients[0].clientId);
    assert.ok(f.calls.some(call => call.name === 'agent scope' && call.id === 'agent-uuid'));
    assert.ok(f.calls.some(call => call.name === 'agent clients'));
    assert.ok(!f.calls.some(call => call.name.startsWith('admin') || call.name.startsWith('queue')));
    assert.equal(canRecalculate(null), false);
    assert.equal(canRecalculate({ role: 'root_admin' }), true);
    f.controller.dispose();
});

test('batch polling backs off, retains scores, and stops at the deadline with no completion claim', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    await f.controller.queue(); // Duplicate clicks cannot enqueue another batch.
    assert.equal(f.controller.getSnapshot().scores[0].calculatedAt, OLD);
    assert.equal(f.controller.getSnapshot().watch.total, 2);
    await f.clock.advance(120000);
    assert.deepEqual(f.calls.filter(call => call.name === 'admin scores').map(call => call.at), [0, 5000, 15000, 35000, 65000, 95000]);
    assert.equal(f.calls.filter(call => call.name === 'admin clients').length, 1, 'polls do not reload client metadata');
    assert.equal(f.calls.filter(call => call.name === 'queue all').length, 1);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.match(f.controller.getSnapshot().notice, /Processing may continue/);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('single-client polling detects a newer timestamp even when the risk score stays unchanged', async () => {
    const f = fixture('root_admin');
    await f.controller.refresh();
    const id = f.clients[0].clientId;
    await f.controller.queue(id);
    f.update(id);
    await f.clock.advance(5000);
    assert.equal(f.calls.filter(call => call.name === 'single score').length, 1);
    assert.equal(f.calls.filter(call => call.name === 'admin scores').length, 1);
    assert.equal(f.controller.getSnapshot().scores.find(score => score.clientId === id).riskScore, 0.86);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.match(f.controller.getSnapshot().notice, /Score updated/);
    await f.clock.advance(180000);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('batch updates track every active client, including those beyond the first page', async () => {
    const f = fixture('admin', 101);
    await f.controller.refresh();
    await f.controller.queue();
    f.clients.slice(0, 100).forEach(client => f.update(client.clientId));
    await f.clock.advance(5000);
    assert.equal(f.controller.getSnapshot().watch.remaining, 1);
    assert.match(f.controller.getSnapshot().notice, /100 of 101/);
    f.update(f.clients[100].clientId);
    await f.clock.advance(10000);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.match(f.controller.getSnapshot().notice, /batch completion is not confirmed/);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('a client with no score keeps waiting on 404 and stops when its first saved score appears', async () => {
    const f = fixture();
    f.setScores([]);
    await f.controller.refresh();
    const id = f.clients[0].clientId;
    await f.controller.queue(id);
    await f.clock.advance(5000); // 404 means no saved score yet, not an error or success.
    assert.equal(f.controller.getSnapshot().watch.remaining, 1);
    assert.equal(f.controller.getSnapshot().error, '');
    f.setScores([{ clientId: id, riskLevel: 'Unscored', riskScore: null, calculatedAt: NEW }]);
    await f.clock.advance(10000);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.equal(f.controller.getSnapshot().scores[0].riskLevel, 'Unscored');
    f.controller.dispose();
});

test('an older or equal timestamp does not count as an observed update', async () => {
    const f = fixture();
    await f.controller.refresh();
    const id = f.clients[0].clientId;
    await f.controller.queue(id);
    await f.clock.advance(5000);
    assert.equal(f.controller.getSnapshot().watch.remaining, 1);
    f.setScores([{ ...f.controller.getSnapshot().scores[0], calculatedAt: '2026-10-23T00:00:00Z' }]);
    await f.clock.advance(10000);
    assert.equal(f.controller.getSnapshot().watch.remaining, 1);
    f.controller.dispose();
});

test('default browser timers retain their platform receiver instead of being called as clock methods', async () => {
    const originalSet = globalThis.setTimeout;
    const originalClear = globalThis.clearTimeout;
    const clock = fakeClock();
    const f = fixture();
    let controller;
    try {
        globalThis.setTimeout = function (fn, ms) {
            assert.ok(this === undefined || this === globalThis, 'browser timers reject an arbitrary receiver');
            return clock.setTimeout(fn, ms);
        };
        globalThis.clearTimeout = function (id) {
            assert.ok(this === undefined || this === globalThis, 'browser timers reject an arbitrary receiver');
            clock.clearTimeout(id);
        };
        controller = createRiskController({ actor: { id: 'admin', role: 'admin' }, visibility: f.visibility,
            api: f.api, clientApi: { listAdminClients: async options => ({ items: f.clients, ...options, totalItems: 2 }) } });
        await controller.refresh();
        await controller.queue();
        assert.equal(clock.pending, 2);
        controller.dispose();
        assert.equal(clock.pending, 0);
    } finally {
        controller?.dispose();
        f.controller.dispose();
        globalThis.setTimeout = originalSet;
        globalThis.clearTimeout = originalClear;
    }
});

test('hidden tabs make no polling requests, resume with backoff, and still respect the wall-clock deadline', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    f.setHidden(true);
    await f.clock.advance(60000);
    assert.equal(f.calls.filter(call => call.name === 'admin scores').length, 1);
    f.setHidden(false);
    await f.clock.advance(5000);
    assert.equal(f.calls.filter(call => call.name === 'admin scores').length, 2);
    f.setHidden(true);
    await f.clock.advance(55000);
    assert.equal(f.controller.getSnapshot().watch, null);
    f.setHidden(false);
    await f.clock.advance(60000);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('refresh errors preserve saved scores, back off and never resend a queued trigger', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    f.api.listAdminScores = async () => { throw new Error('temporarily unavailable'); };
    await f.clock.advance(5000);
    assert.equal(f.controller.getSnapshot().scores.length, 2);
    assert.equal(f.controller.getSnapshot().watch.remaining, 2);
    assert.match(f.controller.getSnapshot().error, /temporarily unavailable/);
    await f.clock.advance(115000);
    assert.equal(f.calls.filter(call => call.name === 'queue all').length, 1);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('authorization failures stop polling rather than repeatedly reading with a rejected session', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    f.api.listAdminScores = async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); };
    await f.clock.advance(5000);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.match(f.controller.getSnapshot().error, /cannot perform/);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('an uncertain POST starts no polling, is never retried, and duplicate clicks stay blocked while submitting', async () => {
    const f = fixture();
    await f.controller.refresh();
    let reject;
    let calls = 0;
    f.api.recalculateAll = () => { calls += 1; return new Promise((_, fail) => { reject = fail; }); };
    const submitting = f.controller.queue();
    await f.controller.queue();
    assert.equal(calls, 1);
    reject(new Error('connection lost'));
    await submitting;
    await f.clock.advance(180000);
    assert.equal(calls, 1);
    assert.equal(f.controller.getSnapshot().watch, null);
    assert.match(f.controller.getSnapshot().error, /could not be confirmed/);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('manual refresh and polling do not overlap; leaving the page aborts and ignores late responses', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    let finish;
    let signal;
    let reads = 0;
    f.api.listAdminScores = options => {
        reads += 1; signal = options.signal;
        return new Promise(resolve => { finish = resolve; });
    };
    await f.clock.advance(5000);
    void f.controller.refresh();
    await f.clock.advance(30000);
    assert.equal(reads, 1);
    f.controller.dispose();
    assert.equal(signal.aborted, true);
    const changes = f.changes;
    finish({ items: [], page: 1, pageSize: 100, totalItems: 0 });
    await settle();
    assert.equal(f.changes, changes, 'an unmounted or previous user page receives no late state');
    assert.equal(f.clock.pending, 0);
});

test('a stalled score request is aborted at the deadline and late data cannot update the page', async () => {
    const f = fixture();
    await f.controller.refresh();
    await f.controller.queue();
    let finish;
    let signal;
    f.api.listAdminScores = options => {
        signal = options.signal;
        return new Promise(resolve => { finish = resolve; });
    };
    await f.clock.advance(120000);
    assert.equal(signal.aborted, true);
    assert.equal(f.controller.getSnapshot().watch, null);
    finish({ items: [], page: 1, pageSize: 100, totalItems: 0 });
    await settle();
    assert.equal(f.controller.getSnapshot().scores.length, 2);
    assert.equal(f.clock.pending, 0);
    f.controller.dispose();
});

test('invalid and interrupted pagination is rejected instead of silently truncating the target set', async () => {
    await assert.rejects(allPages(async () => ({ items: [], page: 1, pageSize: 100, totalItems: 101 }), new AbortController().signal), /list changed/);
    const controller = new AbortController();
    await assert.rejects(allPages(async () => {
        controller.abort();
        return { items: [], page: 1, pageSize: 100, totalItems: 0 };
    }, controller.signal), { name: 'AbortError' });
});
