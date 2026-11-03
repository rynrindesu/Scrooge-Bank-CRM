"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { startRun, scorePage, UnknownRunError, SYSTEM_AGENT } = require("../src/run");
const { runIdFor } = require("../src/ids");
const { makeDeps, steady, quiet, client, AGENT, ADMIN } = require("./helpers");

const MSG = "0f0f0f0f-1111-4111-8111-000000000001";
const scheduled = { type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null };

async function runAll(deps, message = scheduled, messageId = MSG) {
    const run = await startRun(message, { messageId }, deps);
    const results = [];
    for (const page of deps.sent.flatMap((s) => s.pages)) results.push(await scorePage({ type: "page", runId: run.runId, page }, deps));
    return { run, results };
}

test("run start: counts the clients, records the run and its start entry, and queues one message per 100 clients", async () => {
    const deps = makeDeps({ clients: Array.from({ length: 250 }, (_, i) => client(i + 1)) });
    const run = await startRun(scheduled, { messageId: MSG }, deps);

    assert.equal(run.runId, runIdFor(MSG));
    assert.equal(run.runDate, "2026-10-24"); // UTC date, although it is 25 Oct in Singapore
    assert.equal(run.asOf, "2026-10-24T19:00:00.000Z");
    assert.equal(run.totalClients, 250);
    assert.equal(run.totalPages, 3);
    assert.deepEqual(deps.sent, [{ runId: run.runId, pages: [1, 2, 3], options: { requestId: undefined } }]);

    assert.equal(deps.audit.length, 1);
    assert.equal(deps.audit[0].crudAction, "Create");
    assert.equal(deps.audit[0].entityId, run.runId);
    assert.equal(deps.audit[0].agentId, SYSTEM_AGENT);
    assert.deepEqual(deps.audit[0].afterValue, {
        runDate: "2026-10-24", triggeredBy: "Scheduled", clientId: null, totalClients: 250, totalPages: 3, startedAt: run.startedAt,
    });
});

test("run start: a redelivered trigger reuses the run (no second run or entry) and queues the pages again", async () => {
    const deps = makeDeps({ clients: [client(1)] });
    const first = await startRun(scheduled, { messageId: MSG }, deps);
    const again = await startRun(scheduled, { messageId: MSG }, deps);
    assert.equal(again.runId, first.runId);
    assert.equal(deps.store.state.runs.size, 1);
    assert.equal(deps.audit.length, 1);
    assert.equal(deps.sent.length, 2);
    assert.equal(deps.calls.accounts.length, 1);

    await startRun(scheduled, { messageId: "0f0f0f0f-1111-4111-8111-000000000002" }, deps);
    assert.equal(deps.store.state.runs.size, 2, "another trigger message is another run");
});

test("run start: no clients completes the run at once, with start and end entries and nothing queued", async () => {
    const deps = makeDeps({ clients: [] });
    const run = await startRun(scheduled, { messageId: MSG }, deps);
    assert.equal(run.status, "Completed");
    assert.deepEqual(deps.sent, []);
    assert.deepEqual(deps.audit.map((a) => [a.crudAction, a.attributeName]), [["Create", undefined], ["Update", "status"]]);
    assert.equal(deps.audit[1].afterValue.clientsProcessed, 0);
});

test("run start: an Admin recalculation is audited under the Admin and can target one client", async () => {
    const deps = makeDeps({ clients: [client(1), client(2)] });
    const run = await startRun({ type: "run", triggeredBy: "Admin", requestedBy: ADMIN, clientId: client(2).clientId }, { messageId: MSG }, deps);
    assert.deepEqual(deps.calls.accounts[0], { page: 1, pageSize: 1, clientId: client(2).clientId });
    assert.equal(run.totalClients, 1);
    assert.equal(deps.audit[0].agentId, ADMIN);

    await scorePage({ type: "page", runId: run.runId, page: 1 }, deps);
    assert.deepEqual(deps.store.state.scores.map((s) => s.clientId), [client(2).clientId]);
});

test("page: one score per client, Unscored without active accounts, and the run's end entry after the last page", async () => {
    const dormant = { ...quiet(), lastTransactionDate: null };
    const deps = makeDeps({
        clients: [client(1, 2), { ...client(2), accountIds: [] }, client(3)],
        signals: { [client(1).clientId]: steady(), [client(3).clientId]: dormant },
    });
    const { run, results } = await runAll(deps);
    const scores = results[0].scores;

    assert.deepEqual(scores.map((s) => [s.clientId, s.riskLevel, s.basedOnAccountCount]), [
        [client(1).clientId, "Low", 2],
        [client(2).clientId, "Unscored", 0],
        [client(3).clientId, "High", 1],
    ]);
    const [low, unscored, high] = scores;
    assert.equal(unscored.riskScore, null);
    assert.equal(low.reasons, null, "reasons are for High clients only");
    assert.deepEqual(high.reasons, high.topFactors.map((f) => f.label));
    assert.ok(high.reasons.length > 0);
    assert.equal(String(high.riskScore).replace(/^0\./, "").length <= 4, true, "riskScore keeps 4 decimal places");
    assert.equal(high.assignedAgentId, AGENT);
    assert.equal(high.runId, run.runId);

    // Unscored is logged explicitly with its reason.
    const created = deps.audit.filter((a) => a.crudAction === "Create" && a.entityId !== run.runId);
    assert.equal(created.length, 3);
    assert.deepEqual(created.find((a) => a.entityId === client(2).clientId).afterValue,
        { scoreId: unscored.scoreId, runId: run.runId, riskScore: null, riskLevel: "Unscored", basedOnAccountCount: 0, modelVersion: "churn-lr-v1", triggeredBy: "Scheduled", reason: "no active accounts" });
    assert.ok(created.every((a) => a.agentId === SYSTEM_AGENT));

    const end = deps.audit.at(-1);
    assert.deepEqual([end.crudAction, end.entityId, end.attributeName], ["Update", run.runId, "status"]);
    assert.equal(end.afterValue.status, "Completed");
    assert.equal(end.afterValue.clientsProcessed, 3);
    assert.equal(end.afterValue.riskLevelChanges, 0, "a first score is not a change");
    assert.ok(end.afterValue.startedAt && end.afterValue.finishedAt);
});

test("page: a new client with no transactions is Unscored: audited with its reason, no reasoning and no task", async () => {
    const never = { ...quiet(), lastTransactionDate: null };
    const newClient = { ...client(1), oldestAccountOpenedAt: "2026-10-20T00:00:00.000Z" }; // 4 days before the run
    const oldUnused = { ...client(2), oldestAccountOpenedAt: "2026-01-01T00:00:00.000Z" };
    const deps = makeDeps({
        clients: [newClient, oldUnused],
        signals: { [newClient.clientId]: never, [oldUnused.clientId]: never },
    });
    const { results } = await runAll(deps);
    const [fresh, unused] = results[0].scores;

    assert.deepEqual([fresh.riskLevel, fresh.riskScore, fresh.basedOnAccountCount], ["Unscored", null, 0]);
    assert.equal(fresh.reasoning, null);
    assert.equal(fresh.suggestedActions, null);
    assert.equal(fresh.taskId ?? null, null);
    const created = deps.audit.find((a) => a.crudAction === "Create" && a.entityId === newClient.clientId);
    assert.equal(created.afterValue.reason, "new account with no transactions yet");

    assert.notEqual(unused.riskLevel, "Unscored", "past the grace period the client is scored");
    assert.equal(unused.basedOnAccountCount, 1);
});

test("page: a risk level change is audited with the old and new level, accounts and trigger", async () => {
    const deps = makeDeps({ clients: [client(1), client(2)], signals: { [client(1).clientId]: steady(), [client(2).clientId]: steady() } });
    await runAll(deps);
    deps.sources.getTransactionSignals = async (list) => new Map(list.map((c) => [c.clientId, c.clientId === client(2).clientId ? quiet() : steady()]));
    const { run } = await runAll(deps, scheduled, "0f0f0f0f-1111-4111-8111-000000000009");

    const change = deps.audit.filter((a) => a.attributeName === "riskLevel");
    assert.equal(change.length, 1);
    assert.deepEqual(change[0], {
        crudAction: "Update", entityId: client(2).clientId, attributeName: "riskLevel", agentId: SYSTEM_AGENT,
        beforeValue: { riskLevel: "Low" }, afterValue: { riskLevel: "High", basedOnAccountCount: 1, triggeredBy: "Scheduled", runId: run.runId },
    });
    const second = deps.store.state.scores.filter((s) => s.runId === run.runId);
    assert.deepEqual(second.map((s) => s.previousRiskLevel), ["Low", "Low"]);
    assert.equal(deps.store.state.runs.get(run.runId).riskLevelChanges, 1);
    assert.equal(deps.store.state.scores.length, 4, "every run adds a new row per client");
});

test("page: a page delivered twice is scored once; the retry reads back what was written", async () => {
    const deps = makeDeps({ clients: [client(1)] });
    const { run, results } = await runAll(deps);
    const auditCount = deps.audit.length;

    const again = await scorePage({ type: "page", runId: run.runId, page: 1 }, deps);
    assert.equal(again.alreadyDone, true);
    assert.deepEqual(again.scores, results[0].scores);
    assert.equal(deps.audit.length, auditCount);
    assert.equal(deps.store.state.runs.get(run.runId).pagesDone, 1);
    assert.equal(deps.calls.signals.length, 1, "no second round of signal calls");
});

test("page: the run completes only when every page is done, in any order", async () => {
    const deps = makeDeps({ clients: Array.from({ length: 201 }, (_, i) => client(i + 1)) });
    const run = await startRun(scheduled, { messageId: MSG }, deps);
    for (const page of [3, 1]) await scorePage({ type: "page", runId: run.runId, page }, deps);
    assert.equal(deps.store.state.runs.get(run.runId).status, "Running");
    await scorePage({ type: "page", runId: run.runId, page: 2 }, deps);
    const done = deps.store.state.runs.get(run.runId);
    assert.equal(done.status, "Completed");
    assert.equal(done.clientsProcessed, 201);
    assert.equal(deps.audit.filter((a) => a.attributeName === "status").length, 1);
});

test("page: if any write fails, nothing from the page is kept and the error reaches SQS", async () => {
    const deps = makeDeps({ clients: [client(1), client(2)], failAudit: (entry) => entry.entityId === client(2).clientId });
    const run = await startRun(scheduled, { messageId: MSG }, deps);
    await assert.rejects(scorePage({ type: "page", runId: run.runId, page: 1 }, deps), /audit insert failed/);
    assert.equal(deps.store.state.scores.length, 0);
    assert.equal(deps.store.state.pages.length, 0);
    assert.equal(deps.store.state.runs.get(run.runId).pagesDone, 0);
});

test("page: a page for an unknown run is rejected", async () => {
    const deps = makeDeps();
    await assert.rejects(scorePage({ type: "page", runId: runIdFor("nope"), page: 1 }, deps), UnknownRunError);
});
