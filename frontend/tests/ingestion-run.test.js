import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunWatcher, createRunReloadGate } from '../src/api/ingestion-run.js';

// A fake clock and a fake history, so no real time passes and nothing is fetched. `tick()` runs one check, like the timer would.
function setup(overrides = {}) {
    const clock = { time: Date.parse('2026-10-24T09:00:00Z') };
    const history = { items: [] };
    const timers = { callbacks: new Map(), next: 1, cleared: [] };
    const calls = { count: 0, fail: false };
    const watcher = createRunWatcher({
        now: () => clock.time,
        list: async () => { calls.count += 1; if (calls.fail) throw new Error('network down'); return { items: history.items }; },
        setTimer: (fn) => { const id = timers.next++; timers.callbacks.set(id, fn); return id; },
        clearTimer: (id) => { timers.callbacks.delete(id); timers.cleared.push(id); },
        pollMs: 3000, watchMs: 90000, settlePolls: 2,
        ...overrides
    });
    const tick = async (advanceMs = 3000) => { clock.time += advanceMs; for (const fn of [...timers.callbacks.values()]) await fn(); };
    const addBatch = (overrides = {}) => history.items.unshift({ batchId: `b${history.items.length}`, triggeredBy: 'Admin', status: 'Successful', startedAt: new Date(clock.time).toISOString(), processed: 39, accepted: 39, rejected: 0, ...overrides });
    return { watcher, clock, history, timers, calls, tick, addBatch };
}

test('each check asks for the batches since the run was requested, less the clock tolerance', async () => {
    const asked = [];
    const { watcher, clock, tick } = setup({ list: async (options) => { asked.push(options.since); return { items: [] }; } });
    const requestedAt = clock.time;
    watcher.start(requestedAt);
    await tick();
    await tick();
    assert.deepEqual(asked, [requestedAt - 30000, requestedAt - 30000]);
});

test('starting a run shows "waiting" and begins checking the history', () => {
    const { watcher, timers } = setup();
    assert.equal(watcher.getSnapshot().phase, 'idle');
    watcher.start();
    assert.equal(watcher.getSnapshot().phase, 'watching');
    assert.match(watcher.getSnapshot().text, /Waiting for the run to finish/);
    assert.equal(timers.callbacks.size, 1, 'one timer is running');
});

test('new batches show up as they are saved, and the run is finished when they stop changing', async () => {
    const { watcher, tick, addBatch, timers } = setup();
    watcher.start();
    await tick();
    assert.equal(watcher.getSnapshot().phase, 'watching', 'nothing yet');
    addBatch();
    await tick();
    assert.equal(watcher.getSnapshot().phase, 'watching');
    assert.equal(watcher.getSnapshot().batches, 1);
    assert.match(watcher.getSnapshot().text, /1 new batch · 39 records accepted/);
    await tick(); // unchanged once
    assert.equal(watcher.getSnapshot().phase, 'watching');
    await tick(); // unchanged twice: finished
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.equal(watcher.getSnapshot().tone, 'signal');
    assert.equal(timers.callbacks.size, 0, 'the timer is stopped');
});

test('after 15 seconds without a batch the Admin is told why nothing may show up, and it is still not called finished', async () => {
    const { watcher, tick } = setup();
    watcher.start();
    for (let i = 0; i < 4; i += 1) await tick(); // 12 seconds
    assert.match(watcher.getSnapshot().text, /Waiting for the run to finish/);
    await tick(); // 15 seconds
    assert.equal(watcher.getSnapshot().phase, 'watching');
    assert.match(watcher.getSnapshot().text, /No new transactions have been saved yet/);
});

test('a run that saves nothing ends after the waiting time, without claiming the run happened', async () => {
    const { watcher, tick, timers } = setup();
    watcher.start();
    for (let i = 0; i < 29; i += 1) await tick(); // 87 seconds
    assert.equal(watcher.getSnapshot().phase, 'watching');
    await tick(); // 90 seconds
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.match(watcher.getSnapshot().text, /No new batch was saved/);
    assert.match(watcher.getSnapshot().text, /check that the ingestion is running/);
    assert.equal(timers.callbacks.size, 0);
});

test('only Admin batches from this run count, not older or scheduled ones', async () => {
    const { watcher, tick, addBatch, clock } = setup();
    addBatch({ batchId: 'old', startedAt: new Date(clock.time - 3600_000).toISOString() });
    addBatch({ batchId: 'scheduled', triggeredBy: 'Ingestion Scheduler' });
    watcher.start();
    await tick();
    assert.equal(watcher.getSnapshot().batches, 0);
});

test('a failed check does not end the run, but when the time is up the Admin is told the result could not be read', async () => {
    const { watcher, tick, calls } = setup();
    calls.fail = true;
    watcher.start();
    await tick();
    assert.equal(watcher.getSnapshot().phase, 'watching', 'one failed check is not the end');
    calls.fail = false;
    await tick();
    assert.equal(watcher.getSnapshot().phase, 'watching');
    calls.fail = true;
    for (let i = 0; i < 30; i += 1) await tick();
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.equal(watcher.getSnapshot().tone, 'danger');
    assert.match(watcher.getSnapshot().text, /Could not check whether the run finished/);
    assert.doesNotMatch(watcher.getSnapshot().text, /refresh/i, 'the window has no refresh button, so it is not mentioned');
});

test('a run whose checks all fail still reloads the table once at the end, so the history is as current as it can be', async () => {
    const { watcher, tick, calls } = setup({ watchMs: 9000 });
    const open = visit(watcher);
    calls.fail = true;
    watcher.start();
    assert.equal(open.look(), false, 'starting reloads nothing');
    for (let i = 0; i < 4; i += 1) await tick();
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.equal(watcher.getSnapshot().tone, 'danger');
    assert.equal(open.look(), true, 'the run ended without a result');
    assert.equal(open.look(), false);
});

test('listeners are told only when something changed, and the snapshot is the same object until then', async () => {
    const { watcher, tick, addBatch } = setup();
    let told = 0;
    const stop = watcher.subscribe(() => { told += 1; });
    watcher.start();
    assert.equal(told, 1);
    const first = watcher.getSnapshot();
    await tick();
    await tick();
    assert.equal(told, 1, 'checks that find the same thing tell nobody');
    assert.equal(watcher.getSnapshot(), first, 'and the snapshot object is unchanged');
    addBatch();
    await tick();
    assert.equal(told, 2);
    assert.notEqual(watcher.getSnapshot(), first);
    stop();
    await tick();
    assert.equal(told, 2, 'an unsubscribed listener hears nothing');
});

test('a new request replaces the run being followed, and reset stops everything and clears the result', async () => {
    const { watcher, timers, tick, addBatch } = setup();
    watcher.start();
    watcher.start();
    assert.equal(timers.callbacks.size, 1, 'never two timers at once');
    addBatch();
    await tick();
    assert.equal(watcher.getSnapshot().batches, 1);
    watcher.reset();
    assert.equal(watcher.getSnapshot().phase, 'idle');
    assert.equal(watcher.getSnapshot().text, '');
    assert.equal(timers.callbacks.size, 0);
});

test('the window flags: the card is told when the window is open, and a click on the card asks the Clients page to open it', () => {
    const { watcher } = setup();
    let told = 0;
    watcher.subscribe(() => { told += 1; });
    assert.equal(watcher.getSnapshot().viewing, false);
    watcher.setViewing(true);
    assert.equal(watcher.getSnapshot().viewing, true);
    watcher.setViewing(true);
    assert.equal(told, 1, 'saying the same thing again tells nobody');
    watcher.requestOpen();
    assert.equal(watcher.getSnapshot().openRequested, true);
    watcher.consumeOpen();
    assert.equal(watcher.getSnapshot().openRequested, false);
    assert.equal(told, 3);
});

test('the window flags are not lost when a run starts, finishes or is dismissed', async () => {
    const { watcher, tick, addBatch } = setup();
    watcher.setViewing(true);
    watcher.requestOpen();
    watcher.start();
    assert.equal(watcher.getSnapshot().viewing, true);
    assert.equal(watcher.getSnapshot().openRequested, true);
    addBatch();
    await tick(); await tick(); await tick();
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.equal(watcher.getSnapshot().viewing, true);
    watcher.reset();
    assert.equal(watcher.getSnapshot().phase, 'idle');
    assert.equal(watcher.getSnapshot().viewing, true, 'dismissing the result does not close the window');
    assert.equal(watcher.getSnapshot().openRequested, true);
});

test('a result is "seen" only if the Admin was looking at the window when it finished, or opened it afterwards', async () => {
    const watching = setup();
    watching.watcher.setViewing(true);
    watching.watcher.start();
    watching.addBatch();
    await watching.tick(); await watching.tick(); await watching.tick();
    assert.equal(watching.watcher.getSnapshot().phase, 'done');
    assert.equal(watching.watcher.getSnapshot().seen, true, 'finished while the window was in front');
    watching.watcher.setViewing(false);
    assert.equal(watching.watcher.getSnapshot().seen, true, 'leaving the window does not make it unread again');

    const away = setup();
    away.watcher.start();
    away.addBatch();
    await away.tick(); await away.tick(); await away.tick();
    assert.equal(away.watcher.getSnapshot().seen, false, 'finished while the Admin was elsewhere');
    away.watcher.setViewing(true);
    assert.equal(away.watcher.getSnapshot().seen, true, 'opening the window shows the result');

    away.watcher.start();
    assert.equal(away.watcher.getSnapshot().seen, false, 'a new run starts unread');
});

// The Ingestion Runs window reloads its table only when the run it follows has changed since the window opened.
// `open()` is one visit to the window: it makes a gate from the run as it is, and `look()` is the window checking it again.
function visit(watcher) {
    const gate = createRunReloadGate(watcher.getSnapshot());
    return { look: () => gate(watcher.getSnapshot()) };
}

test('opening the window is not a change, however often it is checked on opening (StrictMode checks twice)', () => {
    const { watcher } = setup();
    const window1 = visit(watcher);
    assert.equal(window1.look(), false);
    assert.equal(window1.look(), false);
});

test('leaving and coming back without a reload does not reload the table, though the watcher has changed in between', () => {
    const { watcher } = setup();
    // The window itself tells the watcher it is being looked at, and that it is not any more, on every visit.
    for (let visits = 0; visits < 3; visits += 1) {
        watcher.setViewing(true);
        const open = visit(watcher);
        assert.equal(open.look(), false, `visit ${visits + 1}: the table that was just asked for is current`);
        watcher.setViewing(false);
    }
    assert.ok(watcher.getSnapshot().version > 0, 'the watcher has changed, which is what used to trigger a second request');
});

test('a run started while the window is open reloads the table when batches arrive and when it ends, not when it starts', async () => {
    const { watcher, tick, addBatch } = setup();
    const open = visit(watcher);
    watcher.reset(); // a new run clears the last one first
    assert.equal(open.look(), false, 'still idle: nothing changed in the history');
    watcher.start();
    assert.equal(open.look(), false, 'the run has started, but no batch has been saved yet, so the table has nothing new');
    await tick();
    assert.equal(open.look(), false, 'a check that finds nothing is not a change');
    addBatch();
    await tick();
    assert.equal(open.look(), true, 'a batch has appeared');
    assert.equal(open.look(), false, 'looking again finds nothing new');
    await tick();
    await tick();
    assert.equal(watcher.getSnapshot().phase, 'done');
    assert.equal(open.look(), true, 'the run has ended with batches saved');
    assert.equal(open.look(), false);
});

test('a run that saves nothing never reloads the table', async () => {
    const { watcher, tick } = setup({ watchMs: 9000 });
    const open = visit(watcher);
    watcher.start();
    await tick(); await tick(); await tick(); await tick();
    assert.equal(watcher.getSnapshot().phase, 'done', 'the waiting time is over');
    assert.equal(open.look(), false);
});

test('starting a second run after a finished one does not reload until a batch arrives', async () => {
    const { watcher, tick, addBatch } = setup();
    watcher.start();
    addBatch();
    await tick(); await tick(); await tick();
    assert.equal(watcher.getSnapshot().phase, 'done');
    const open = visit(watcher);
    assert.equal(open.look(), false, 'a finished run from earlier is not a change');
    let reloads = 0;
    watcher.reset();
    if (open.look()) reloads += 1;
    watcher.start();
    if (open.look()) reloads += 1;
    assert.equal(reloads, 0, 'clearing the old run, and starting the new one, show nothing new');
    addBatch();
    await tick();
    assert.equal(open.look(), true, 'the new run\'s batch is a change');
});

test('dismissing a finished result does not reload the table', async () => {
    const { watcher, tick, addBatch } = setup();
    watcher.start();
    addBatch();
    await tick(); await tick(); await tick();
    const open = visit(watcher);
    watcher.reset();
    assert.equal(open.look(), false);
});

test('a run already in progress when the window opens is followed from there', async () => {
    const { watcher, tick, addBatch } = setup();
    watcher.start();
    const open = visit(watcher);
    assert.equal(open.look(), false, 'the table just loaded already shows what there is');
    addBatch();
    await tick();
    assert.equal(open.look(), true, 'then a new batch is a change');
});
