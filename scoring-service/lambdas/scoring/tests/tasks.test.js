"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { churnTaskKey, taskNotes, dueDateFor, readTaskResponse, createTaskCreator, TaskCreationError } = require("../src/tasks");
const { uuidV5 } = require("../src/ids");
const { startRun, scorePage } = require("../src/run");
const { makeDeps, fakeTaskService, steady, quiet, client, AGENT, silent, T0 } = require("./helpers");

const DAY = 24 * 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCHEDULED = { type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null };

async function runOnce(deps, messageId = `m-${Math.random()}`) {
    const run = await startRun(SCHEDULED, { messageId }, deps);
    return { run, result: await scorePage({ type: "page", runId: run.runId, page: 1 }, deps) };
}

/** One High client (no activity), one Low client and one Unscored client. */
const mixed = () => ({ clients: [client(1), client(2), { ...client(3), accountIds: [] }], signals: { [client(1).clientId]: quiet(), [client(2).clientId]: steady() } });

test("key: churnTaskKey is a UUID v5 of churn-<clientId>-<runDate>", () => {
    const key = churnTaskKey(client(1).clientId, "2026-10-24");
    assert.match(key, UUID, "a plain string would be rejected with 400 by the idempotency middleware");
    assert.equal(key, uuidV5(`churn-${client(1).clientId}-2026-10-24`));
    assert.equal(churnTaskKey(client(1).clientId, "2026-10-24"), key);
    assert.notEqual(churnTaskKey(client(1).clientId, "2026-10-25"), key);
    assert.equal(dueDateFor("2026-10-30"), "2026-11-01");
});

test("task: a High client gets POST /api/tasks after its score has committed, with the reasoning in the notes", async () => {
    const service = fakeTaskService();
    const deps = makeDeps({ ...mixed(), taskService: service });
    let scoresWhenCalled = -1;
    const wrapped = deps.tasks;
    deps.tasks = { followUp: async (scores, run) => { scoresWhenCalled = deps.store.state.scores.length; return wrapped.followUp(scores, run); } };
    const { run, result } = await runOnce(deps);

    assert.equal(scoresWhenCalled, 3, "all three scores were saved before any task call");
    assert.equal(service.calls.length, 1, "Low and Unscored clients get no task");
    const [call] = service.calls;
    const high = result.scores.find((s) => s.riskLevel === "High");
    assert.equal(call.url, "https://api.example.test/api/tasks");
    assert.equal(call.method, "POST");
    assert.equal(call.idempotencyKey, churnTaskKey(client(1).clientId, run.runDate));
    assert.deepEqual(Object.keys(call.body).sort(), ["assignedAgentId", "clientId", "dueDate", "newHighEpisode", "notes", "priority"]);
    assert.deepEqual([call.body.clientId, call.body.assignedAgentId, call.body.priority, call.body.dueDate, call.body.newHighEpisode],
        [client(1).clientId, AGENT, "High", dueDateFor(run.runDate), true]);
    assert.match(call.body.notes, /^Churn risk High \(\d+\/100\)\./);
    assert.ok(call.body.notes.includes(`Reasoning: ${high.reasoning}`));
    for (const action of high.suggestedActions) assert.ok(call.body.notes.includes(`- ${action}`));
    for (const reason of high.reasons) assert.ok(call.body.notes.includes(reason));
});

test("task: a created task (201) and an existing one under the cooldown (200) are both recorded and audited", async () => {
    const service = fakeTaskService();
    const deps = makeDeps({ ...mixed(), taskService: service });
    const first = (await runOnce(deps)).result.scores.find((s) => s.riskLevel === "High");
    deps.now = () => T0 + DAY; // the next night: a new run date, so a new idempotency key
    const second = (await runOnce(deps)).result.scores.find((s) => s.riskLevel === "High");

    assert.notEqual(service.calls[1].idempotencyKey, service.calls[0].idempotencyKey);
    assert.equal(first.taskCreated, true);
    assert.equal(second.taskCreated, false);
    assert.equal(second.taskId, first.taskId, "the existing open task comes back");
    assert.deepEqual(deps.store.state.scores.filter((s) => s.taskId).map((s) => [s.taskId, s.taskCreated]), [[first.taskId, true], [first.taskId, false]]);

    const entries = deps.audit.filter((a) => a.attributeName === "followUpTask");
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((e) => [e.entityId, e.afterValue.taskId, e.afterValue.created]), [[client(1).clientId, first.taskId, true], [client(1).clientId, first.taskId, false]]);
    assert.deepEqual(Object.keys(entries[0].afterValue).sort(), ["assignedAgentId", "created", "newHighEpisode", "runId", "scoreId", "taskId", "triggerReason"]);
    assert.equal(entries[0].afterValue.assignedAgentId, AGENT);
    assert.equal(entries[0].afterValue.triggerReason, "High churn risk");
    assert.equal(entries[0].agentId, "system:scoring");
    // Still High the next night: not a new episode.
    assert.deepEqual(service.calls.map((c) => c.body.newHighEpisode), [true, false]);
});

test("task: a client that left High and came back is a new High episode", async () => {
    const service = fakeTaskService();
    const deps = makeDeps({ clients: [client(1)], signals: { [client(1).clientId]: quiet() }, taskService: service });
    await runOnce(deps);
    deps.now = () => T0 + DAY;
    deps.sources.getTransactionSignals = async (list) => new Map(list.map((c) => [c.clientId, steady()]));
    await runOnce(deps);
    deps.now = () => T0 + 2 * DAY;
    deps.sources.getTransactionSignals = async (list) => new Map(list.map((c) => [c.clientId, quiet()]));
    await runOnce(deps);
    assert.deepEqual(service.calls.map((c) => c.body.newHighEpisode), [true, true]);
});

test("task: a page delivered again creates no second task and no second audit entry", async () => {
    const service = fakeTaskService();
    const deps = makeDeps({ ...mixed(), taskService: service });
    const { run } = await runOnce(deps);
    const again = await scorePage({ type: "page", runId: run.runId, page: 1 }, deps);
    assert.equal(again.alreadyDone, true);
    assert.equal(service.calls.length, 1);
    assert.equal(deps.audit.filter((a) => a.attributeName === "followUpTask").length, 1);
});

test("task: if recording fails after the call, the retry sends the same key and gets the same task back", async () => {
    const service = fakeTaskService();
    let failOnce = true;
    const deps = makeDeps({ ...mixed(), taskService: service, failAudit: (entry) => entry.attributeName === "followUpTask" && failOnce && !(failOnce = false) });
    const { run } = await assert.rejects(runOnce(deps), TaskCreationError).then(() => ({ run: [...deps.store.state.runs.values()][0] }));
    assert.equal(deps.store.state.scores.length, 3, "the scores are saved even though the task step failed");
    assert.equal(deps.store.state.scores.find((s) => s.riskLevel === "High").taskId, undefined);

    // SQS redelivers the page, even after midnight: the key comes from the run's date, not the clock.
    deps.now = () => Date.parse("2026-10-26T01:00:00Z");
    const retry = await scorePage({ type: "page", runId: run.runId, page: 1 }, deps);
    assert.equal(service.calls.length, 2);
    assert.equal(service.calls[1].idempotencyKey, service.calls[0].idempotencyKey);
    assert.equal(service.open.size, 1, "one task only");
    assert.equal(retry.scores.find((s) => s.riskLevel === "High").taskId, [...service.open.values()][0]);
    assert.equal(deps.audit.filter((a) => a.attributeName === "followUpTask").length, 1);
});

test("task: when interaction-service is down, every High client is tried, then the page fails for SQS to retry", async () => {
    let down = true;
    const service = fakeTaskService({ fail: () => down });
    const clients = [client(1), client(2)];
    const deps = makeDeps({ clients, taskService: service }); // both quiet, so both High
    const runId = (await startRun(SCHEDULED, { messageId: "m-down" }, deps)).runId;
    await assert.rejects(scorePage({ type: "page", runId, page: 1 }, deps), (err) => err instanceof TaskCreationError && err.failures.length === 2);
    assert.equal(service.calls.length, 2);

    down = false;
    const retry = await scorePage({ type: "page", runId, page: 1 }, deps);
    assert.deepEqual(retry.scores.map((s) => s.taskCreated), [true, true]);
});

test("task: TASK_MODE=off skips the calls (before interaction-service is deployed)", async () => {
    const deps = makeDeps(mixed());
    const { result } = await runOnce(deps);
    assert.equal(deps.tasks.mode, "off");
    assert.deepEqual(result.tasks, []);
    assert.equal(result.scores.find((s) => s.riskLevel === "High").taskId, undefined);
    assert.throws(() => createTaskCreator({ mode: "api", env: {}, logger: silent }), /INTERACTION_SERVICE_URL/);
    assert.throws(() => createTaskCreator({ mode: "sometimes", logger: silent }), /TASK_MODE/);
});

test("response and notes: created comes from the body, or the status when the body has none", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    assert.deepEqual(readTaskResponse({ status: 200, data: { taskId: id, created: false } }), { taskId: id, created: false });
    assert.deepEqual(readTaskResponse({ status: 201, data: { taskId: id.toUpperCase() } }), { taskId: id, created: true });
    assert.throws(() => readTaskResponse({ status: 201, data: { taskId: "x" } }), /taskId/);
    const notes = taskNotes({ riskScore: 0.876, reasons: ["No recent transactions"], reasoning: null, suggestedActions: null });
    assert.equal(notes, "Churn risk High (88/100).\nReasons: No recent transactions.\nAI reasoning is not available for this score.");
});

test("task: two runs on the same date share the key, so a same-day Admin rerun creates no second task", async () => {
    const service = fakeTaskService();
    const deps = makeDeps({ ...mixed(), taskService: service });
    await runOnce(deps);
    await runOnce(deps);
    assert.equal(service.calls.length, 2);
    assert.equal(service.calls[0].idempotencyKey, service.calls[1].idempotencyKey);
    assert.equal(service.open.size, 1);
});
