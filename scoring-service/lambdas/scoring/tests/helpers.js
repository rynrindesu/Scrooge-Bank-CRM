"use strict";
/**
 * Test doubles for the scoring run: an in-memory store with the same functions as src/store.js,
 * a transaction that rolls back on error, an audit recorder and fake signal sources.
 */

const { randomUUID } = require("node:crypto");

const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
const AGENT = "99999999-9999-4999-8999-999999999999";
const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T0 = Date.parse("2026-10-24T19:00:00Z"); // 03:00 on 25 Oct in Singapore

const clone = (value) => structuredClone(value);

function memoryStore() {
    const state = { runs: new Map(), pages: [], scores: [] };
    let clock = 0;
    const tick = () => new Date(T0 + 1000 * (clock += 1)).toISOString();

    const store = {
        state,
        async findRun(db, runId) {
            return clone(state.runs.get(runId) || null);
        },
        async insertRun(db, run) {
            if (state.runs.has(run.runId)) return null;
            const row = { ...run, pagesDone: 0, clientsProcessed: 0, riskLevelChanges: 0, status: "Running", startedAt: tick(), finishedAt: null };
            state.runs.set(run.runId, row);
            return clone(row);
        },
        async findPage(db, runId, page) {
            const row = state.pages.find((p) => p.runId === runId && p.page === page);
            return row ? { page, clientIds: [...row.clientIds] } : null;
        },
        async insertPage(db, runId, page, clientIds) {
            if (state.pages.some((p) => p.runId === runId && p.page === page)) return false;
            state.pages.push({ runId, page, clientIds: [...clientIds] });
            return true;
        },
        async previousScores(db, clientIds, runId) {
            const latest = new Map();
            for (const s of state.scores) {
                if (s.runId !== runId && clientIds.includes(s.clientId)) latest.set(s.clientId, s);
            }
            return new Map([...latest].map(([id, s]) => [id, clone(s)]));
        },
        async insertScore(db, score) {
            if (state.scores.some((s) => s.clientId === score.clientId && s.runId === score.runId)) return null;
            const row = { scoreId: randomUUID(), ...clone(score), calculatedAt: tick() };
            state.scores.push(row);
            return clone(row);
        },
        async recordTask(db, scoreId, { taskId, created }) {
            const row = state.scores.find((s) => s.scoreId === scoreId);
            if (!row || row.taskId) return false;
            Object.assign(row, { taskId, taskCreated: created });
            return true;
        },
        async scoresForRun(db, runId, clientIds) {
            return clone(state.scores.filter((s) => s.runId === runId && clientIds.includes(s.clientId)));
        },
        async addPageToRun(db, runId, { clients, changes }) {
            const run = state.runs.get(runId);
            run.pagesDone += 1;
            run.clientsProcessed += clients;
            run.riskLevelChanges += changes;
            return clone(run);
        },
        async completeRun(db, runId) {
            const run = state.runs.get(runId);
            if (run.status !== "Running") return null;
            Object.assign(run, { status: "Completed", finishedAt: tick() });
            return clone(run);
        },
    };
    return store;
}

/** deps for startRun/scorePage. clientsByPage: the client-service pages, as plain lists. */
/** A reasoner whose "Bedrock" is the stub writer (or the writer you pass), with the default settings. */
function makeReasoner({ writer, settings, now = () => T0, logger = silent } = {}) {
    const { createReasoner } = require("../src/reasoning");
    const { createStubWriter } = require("../src/reasoning/writer");
    const { DEFAULTS } = require("../src/reasoning/policy");
    return createReasoner({ writer: writer || createStubWriter(), settings: settings || { ...DEFAULTS }, now, logger });
}

function makeDeps({ clients = [], signals = {}, complaints = {}, scoreClient, failAudit, reasoner, taskService } = {}) {
    const store = memoryStore();
    const audit = [];
    const sent = [];
    const calls = { accounts: [], signals: [], complaints: [] };
    const deps = {
        db: {},
        store,
        audit,
        sent,
        calls,
        now: () => T0,
        logger: silent,
        async withTransaction(fn) {
            const before = clone(store.state);
            const auditLength = audit.length;
            try {
                return await fn({ tx: true });
            } catch (err) {
                Object.assign(store.state, before);
                audit.length = auditLength;
                throw err;
            }
        },
        async writeAudit(tx, entry) {
            if (!tx || !tx.tx) throw new Error("writeAudit outside a transaction");
            if (failAudit && failAudit(entry)) throw new Error("audit insert failed");
            audit.push(clone(entry));
        },
        async sendPages(runId, pages, options) {
            sent.push({ runId, pages: [...pages], options });
        },
        scoreClient: scoreClient || require("../src/model/score").scoreClient,
        reasoner: reasoner || makeReasoner(),
        tasks: null, // set below, once withTransaction and writeAudit exist
        sources: {
            async getActiveAccounts({ page, pageSize, clientId }) {
                calls.accounts.push({ page, pageSize, clientId });
                const matching = clientId ? clients.filter((c) => c.clientId === clientId) : clients;
                return { items: clone(matching.slice((page - 1) * pageSize, page * pageSize)), page, pageSize, totalItems: matching.length };
            },
            async getTransactionSignals(list) {
                calls.signals.push(list);
                return new Map(list.map((c) => [c.clientId, signals[c.clientId] || quiet()]));
            },
            async getComplaintCounts(ids, options) {
                calls.complaints.push({ ids, options });
                return Object.fromEntries(ids.map((id) => [id, complaints[id] || 0]));
            },
        },
    };
    const { createTaskCreator } = require("../src/tasks");
    deps.tasks = createTaskCreator({
        mode: taskService ? "api" : "off",
        env: { INTERACTION_SERVICE_URL: "https://api.example.test/" },
        callService: taskService,
        store,
        withTransaction: deps.withTransaction,
        writeAudit: deps.writeAudit,
        logger: silent,
    });
    return deps;
}

/**
 * A fake interaction-service POST /api/tasks with the cooldown's two answers: 201 with a new task,
 * or 200 with the existing open task. Replays the first answer for a repeated Idempotency-Key.
 */
function fakeTaskService({ fail } = {}) {
    const calls = [];
    const open = new Map(); // clientId -> taskId
    const byKey = new Map();
    const service = async (url, options) => {
        calls.push({ url, ...clone(options) });
        if (fail && fail(options)) throw Object.assign(new Error("Service unavailable"), { name: "AppError", code: "DEPENDENCY_UNAVAILABLE" });
        if (byKey.has(options.idempotencyKey)) return clone(byKey.get(options.idempotencyKey));
        const existing = open.get(options.body.clientId);
        const response = existing
            ? { status: 200, data: { taskId: existing, created: false } }
            : { status: 201, data: { taskId: randomUUID(), created: true } };
        if (!existing) open.set(options.body.clientId, response.data.taskId);
        byKey.set(options.idempotencyKey, response);
        return clone(response);
    };
    return Object.assign(service, { calls, open });
}

/** A steady client: recent activity like the month before. */
function steady() {
    return { lastTransactionDate: new Date(T0 - 86400000).toISOString(), recentCount: 20, previousCount: 20, recentNetFlow: 800, previousNetFlow: 800, recentFailedCount: 0 };
}

/** A client with no transactions at all. */
function quiet() {
    return { lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 };
}

const clientId = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const accountId = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const client = (n, accounts = 1) => ({ clientId: clientId(n), assignedAgentId: AGENT, accountIds: Array.from({ length: accounts }, (_, i) => accountId(n * 10 + i)) });

module.exports = { silent, memoryStore, makeDeps, makeReasoner, fakeTaskService, steady, quiet, client, clientId, accountId, AGENT, ADMIN, T0 };
