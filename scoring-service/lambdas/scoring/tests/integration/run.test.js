"use strict";
/**
 * startRun() and scorePage() against real Postgres: the team's setup SQL and the scoring
 * migrations, as scoring_svc (test-env/). Signal sources and the page queue are fakes.
 * Run with: npm run test:integration --workspace crm-scoring
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { query, withTransaction, closePool, writeAudit } = require("@crm/shared");
const store = require("../../src/store");
const { startRun, scorePage } = require("../../src/run");
const { scoreClient } = require("../../src/model/score");
const { createTaskCreator } = require("../../src/tasks");
const { makeDeps, fakeTaskService, steady, quiet, client, silent } = require("../helpers");

/** makeDeps() with the real database in place of the in-memory store. */
function realDeps(options = {}) {
    const deps = makeDeps(options);
    const tasks = createTaskCreator({
        mode: options.taskService ? "api" : "off",
        env: { INTERACTION_SERVICE_URL: "https://api.example.test" },
        callService: options.taskService,
        store,
        withTransaction,
        writeAudit,
        logger: silent,
    });
    return { ...deps, db: { query }, store, withTransaction, writeAudit, scoreClient, tasks, now: Date.now };
}

const auditFor = async (entityId) =>
    (await query("SELECT crud_action, attribute_name, before_value, after_value, agent_id FROM audit_log WHERE entity_id = $1 ORDER BY date_time, log_id", [entityId])).rows;

async function scoreAll(deps, message = { type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null }) {
    const run = await startRun(message, { messageId: randomUUID() }, deps);
    const pages = deps.sent.filter((s) => s.runId === run.runId).flatMap((s) => s.pages);
    const results = [];
    for (const page of pages) results.push(await scorePage({ type: "page", runId: run.runId, page }, deps));
    return { run: await store.findRun({ query }, run.runId), results };
}

test.after(() => closePool());

test("migration: the scoring tables exist in the scoring schema", async () => {
    const { rows } = await query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'scoring' ORDER BY table_name",
    );
    assert.deepEqual(rows.map((r) => r.table_name), ["audit_log", "client_risk_score", "scoring_run", "scoring_run_page"]);
});

test("a full run: scores, Unscored, audit rows and the run's totals in the database", async () => {
    const [a, b, c] = [client(101, 2), { ...client(102), accountIds: [] }, client(103)];
    const deps = realDeps({ clients: [a, b, c], signals: { [a.clientId]: steady(), [c.clientId]: quiet() } });
    const { run } = await scoreAll(deps);

    assert.equal(run.status, "Completed");
    assert.equal(run.clientsProcessed, 3);
    assert.equal(run.totalPages, 1);
    assert.match(run.runDate, /^\d{4}-\d{2}-\d{2}$/);

    const rows = (await query("SELECT client_id, risk_level, risk_score, based_on_account_count, reasons, model_version FROM client_risk_score WHERE run_id = $1 ORDER BY client_id", [run.runId])).rows;
    assert.deepEqual(rows.map((r) => [r.client_id, r.risk_level, r.based_on_account_count]), [
        [a.clientId, "Low", 2], [b.clientId, "Unscored", 0], [c.clientId, "High", 1],
    ]);
    assert.equal(rows[1].risk_score, null);
    assert.ok(Array.isArray(rows[2].reasons) && rows[2].reasons.length > 0);
    assert.equal(rows[0].reasons, null);

    const unscored = await auditFor(b.clientId);
    assert.equal(unscored.length, 1);
    assert.equal(unscored[0].crud_action, "Create");
    assert.equal(unscored[0].agent_id, "system:scoring");
    assert.equal(JSON.parse(unscored[0].after_value).reason, "no active accounts");

    const runAudit = await auditFor(run.runId);
    assert.deepEqual(runAudit.map((r) => [r.crud_action, r.attribute_name]), [["Create", null], ["Update", "status"]]);
    const end = JSON.parse(runAudit[1].after_value);
    assert.equal(end.clientsProcessed, 3);
    assert.equal(end.riskLevelChanges, 0);
});

test("a second run adds new rows, records the previous level and audits only real changes", async () => {
    const [a, b] = [client(201), client(202)];
    const deps = realDeps({ clients: [a, b], signals: { [a.clientId]: steady(), [b.clientId]: steady() } });
    await scoreAll(deps);
    deps.sources.getTransactionSignals = async (list) => new Map(list.map((x) => [x.clientId, x.clientId === b.clientId ? quiet() : steady()]));
    const { run } = await scoreAll(deps);

    assert.equal(run.riskLevelChanges, 1);
    const latest = (await query("SELECT client_id, risk_level, previous_risk_level FROM client_risk_score WHERE run_id = $1 ORDER BY client_id", [run.runId])).rows;
    assert.deepEqual(latest.map((r) => [r.risk_level, r.previous_risk_level]), [["Low", "Low"], ["High", "Low"]]);
    const changes = (await auditFor(b.clientId)).filter((r) => r.attribute_name === "riskLevel");
    assert.equal(changes.length, 1);
    assert.deepEqual(JSON.parse(changes[0].before_value), { riskLevel: "Low" });
    assert.equal((await query("SELECT count(*)::int AS n FROM client_risk_score WHERE client_id = $1", [a.clientId])).rows[0].n, 2);
});

test("the same page delivered twice at once is scored once", async () => {
    const clients = [client(301), client(302)];
    const deps = realDeps({ clients });
    const run = await startRun({ type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null }, { messageId: randomUUID() }, deps);
    const [first, second] = await Promise.all([1, 1].map((page) => scorePage({ type: "page", runId: run.runId, page }, deps)));
    assert.equal([first, second].filter((r) => r.alreadyDone).length, 1);
    assert.deepEqual(second.scores.map((s) => s.clientId).sort(), first.scores.map((s) => s.clientId).sort());

    const counts = (await query("SELECT (SELECT count(*)::int FROM client_risk_score WHERE run_id = $1) AS scores, (SELECT count(*)::int FROM scoring_run_page WHERE run_id = $1) AS pages, (SELECT pages_done FROM scoring_run WHERE run_id = $1) AS done", [run.runId])).rows[0];
    assert.deepEqual(counts, { scores: 2, pages: 1, done: 1 });
});

test("an Admin recalculation for one client is recorded under the Admin", async () => {
    const admin = randomUUID();
    const target = client(401);
    const deps = realDeps({ clients: [client(400), target] });
    const { run } = await scoreAll(deps, { type: "run", triggeredBy: "Admin", requestedBy: admin, clientId: target.clientId });
    assert.equal(run.requestedBy, admin);
    assert.equal(run.clientId, target.clientId);
    assert.equal(run.clientsProcessed, 1);
    assert.equal((await auditFor(run.runId))[0].agent_id, admin);
});

test("constraints: an Unscored row cannot carry a score, and a client is scored once per run", async () => {
    const deps = realDeps({ clients: [client(501)] });
    const { run } = await scoreAll(deps);
    const base = { clientId: randomUUID(), runId: run.runId, assignedAgentId: randomUUID(), riskLevel: "Unscored", previousRiskLevel: null, basedOnAccountCount: 0, topFactors: [], modelVersion: "churn-lr-v1" };
    await assert.rejects(store.insertScore({ query }, { ...base, riskScore: 0.5 }), /client_risk_score_unscored_has_no_score/);
    await assert.rejects(store.insertScore({ query }, { ...base, riskLevel: "Low", riskScore: 0.1, reasons: ["x"] }), /client_risk_score/);
    assert.equal(await store.insertScore({ query }, { ...base, clientId: client(501).clientId, riskScore: null }), null);
});

test("reasoning (IDT-76): stored for High rows, reused by the next run, refused on other levels", async () => {
    const high = client(601);
    const deps = realDeps({ clients: [high], signals: { [high.clientId]: quiet() } });
    const first = await scoreAll(deps);
    const second = await scoreAll(deps);

    const rows = (await query(
        `SELECT run_id, risk_level, reasoning, suggested_actions, reasoning_generated_at, reasoning_reasons, reasoning_reused, reasoning_model
           FROM client_risk_score WHERE client_id = $1 ORDER BY calculated_at`, [high.clientId])).rows;
    assert.deepEqual(rows.map((r) => [r.run_id, r.risk_level, r.reasoning_reused]), [[first.run.runId, "High", false], [second.run.runId, "High", true]]);
    assert.ok(rows[0].reasoning.length > 0);
    assert.ok(Array.isArray(rows[0].suggested_actions) && rows[0].suggested_actions.length > 0);
    assert.equal(rows[1].reasoning, rows[0].reasoning);
    assert.equal(rows[1].reasoning_generated_at.toISOString(), rows[0].reasoning_generated_at.toISOString());
    assert.deepEqual(rows[1].reasoning_reasons, rows[0].reasoning_reasons);
    assert.equal(rows[0].reasoning_model, "stub");

    const entries = (await auditFor(high.clientId)).filter((r) => r.attribute_name === "reasoning").map((r) => JSON.parse(r.after_value));
    assert.deepEqual(entries.map((e) => e.reasoningReused), [false, true]);

    const base = { clientId: randomUUID(), runId: first.run.runId, assignedAgentId: randomUUID(), riskLevel: "Low", riskScore: 0.1, previousRiskLevel: null, basedOnAccountCount: 1, topFactors: [], modelVersion: "churn-lr-v1" };
    await assert.rejects(store.insertScore({ query }, { ...base, reasoning: "x", reasoningGeneratedAt: new Date().toISOString(), reasoningReasons: [], reasoningRiskScore: 0.1, reasoningModel: "m", reasoningReused: false }), /client_risk_score_reasoning_high_only/);
    await assert.rejects(store.insertScore({ query }, { ...base, riskLevel: "High", riskScore: 0.9, reasons: ["x"], reasoning: "x" }), /client_risk_score_reasoning_complete/);
});

test("follow-up task (IDT-77): the taskId is stored on the High score and audited, once", async () => {
    const service = fakeTaskService();
    const [high, low] = [client(701), client(702)];
    const deps = realDeps({ clients: [high, low], signals: { [high.clientId]: quiet(), [low.clientId]: steady() }, taskService: service });
    const { run } = await scoreAll(deps);
    await scorePage({ type: "page", runId: run.runId, page: 1 }, deps); // redelivered page

    assert.equal(service.calls.length, 1);
    const rows = (await query("SELECT client_id, risk_level, task_id, task_created FROM client_risk_score WHERE run_id = $1 ORDER BY client_id", [run.runId])).rows;
    assert.deepEqual(rows.map((r) => [r.risk_level, r.task_id, r.task_created]), [["High", [...service.open.values()][0], true], ["Low", null, null]]);
    const entries = (await auditFor(high.clientId)).filter((r) => r.attribute_name === "followUpTask");
    assert.equal(entries.length, 1);
    assert.equal(JSON.parse(entries[0].after_value).taskId, rows[0].task_id);

    await assert.rejects(query("UPDATE client_risk_score SET task_id = $1, task_created = true WHERE run_id = $2 AND client_id = $3", [randomUUID(), run.runId, low.clientId]), /client_risk_score_task_high_only/);
    await assert.rejects(query("UPDATE client_risk_score SET task_created = NULL WHERE run_id = $1 AND client_id = $2", [run.runId, high.clientId]), /client_risk_score_task_complete/);
});
