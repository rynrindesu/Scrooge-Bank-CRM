"use strict";

/**
 * Batch churn scoring (Feature 4, IDT-74).
 *
 * startRun(message, { messageId })   a "run" message (nightly schedule or Admin recalculation)
 *   1. Counts the clients (client-service), creates the scoring_run row and its start audit entry.
 *      The run's id comes from the SQS message id, so a redelivered trigger reuses the same run.
 *   2. Queues one "page" message per 100 clients on crm-scoring-queue.
 *   A run with no clients is completed straight away.
 *
 * scorePage(message)                  a "page" message
 *   1. Signals for the page's clients (src/signals: client-service, transaction-service,
 *      interaction-service).
 *   2. riskScore and riskLevel from the model (src/model/score.js). No active accounts = Unscored.
 *   3. High clients only: reasoning and suggested actions, new from Bedrock or reused (IDT-76,
 *      src/reasoning). Done before the transaction, so no call holds it open.
 *   4. One transaction: a client_risk_score row per client, its audit rows, the page marked done
 *      and the run's totals. The page that completes the run also writes the run's end entry.
 *   5. After it commits, High clients only: a follow-up task through interaction-service (IDT-77,
 *      src/tasks.js), with the taskId recorded on the score.
 *   A page that is already done (SQS delivered it twice) is not scored again, but step 5 runs for
 *   any High score whose task is not recorded yet.
 *
 * Audit entries (scoring.audit_log, agent "system:scoring", or the Admin's userId for an Admin run):
 *   run started     Create  entity runId   runDate, triggeredBy, totals, startedAt
 *   run finished    Update  entity runId   status: start and end time, clients processed, changes
 *   client scored   Create  entity clientId  the score; Unscored adds reason "no active accounts"
 *   level changed   Update  entity clientId  riskLevel old -> new, basedOnAccountCount, triggeredBy
 *   reasoning       Update  entity clientId  High only: modelVersion, selected reasons,
 *                                            reasoningGeneratedAt, reasoningReused
 *   follow-up task  Update  entity clientId  High only: taskId, created, assignedAgentId, trigger
 */

const { gatherPage } = require("./signals");
const { runIdFor } = require("./ids");
const { logger: defaultLogger } = require("./logger");

const PAGE_SIZE = 100;
const SYSTEM_AGENT = "system:scoring";
const UNSCORED_REASON = "no active accounts";

class UnknownRunError extends Error {
    constructor(runId) {
        super("A scoring page refers to a run that does not exist");
        this.name = "UnknownRunError";
        this.runId = runId;
    }
}

const agentFor = (run) => run.requestedBy || SYSTEM_AGENT;
const roundScore = (value) => (value === null ? null : Math.round(value * 10000) / 10000);

async function auditRunEnd(deps, tx, run) {
    await deps.writeAudit(tx, {
        crudAction: "Update",
        entityId: run.runId,
        attributeName: "status",
        beforeValue: { status: "Running" },
        afterValue: {
            status: run.status,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            clientsProcessed: run.clientsProcessed,
            riskLevelChanges: run.riskLevelChanges,
        },
        agentId: agentFor(run),
    });
}

async function startRun(message, { messageId }, deps) {
    const runId = runIdFor(messageId);
    let run = await deps.store.findRun(deps.db, runId);
    if (!run) {
        const asOf = new Date(deps.now()).toISOString();
        const { totalItems } = await deps.sources.getActiveAccounts({ page: 1, pageSize: 1, clientId: message.clientId });
        const draft = {
            runId,
            runDate: asOf.slice(0, 10), // UTC date, as the churn task key requires
            asOf,
            triggeredBy: message.triggeredBy,
            requestedBy: message.requestedBy,
            clientId: message.clientId,
            totalClients: totalItems,
            totalPages: Math.ceil(totalItems / PAGE_SIZE),
        };
        run = await deps.withTransaction(async (tx) => {
            const inserted = await deps.store.insertRun(tx, draft);
            if (!inserted) return deps.store.findRun(tx, runId);
            await deps.writeAudit(tx, {
                crudAction: "Create",
                entityId: runId,
                afterValue: {
                    runDate: inserted.runDate,
                    triggeredBy: inserted.triggeredBy,
                    clientId: inserted.clientId,
                    totalClients: inserted.totalClients,
                    totalPages: inserted.totalPages,
                    startedAt: inserted.startedAt,
                },
                agentId: agentFor(inserted),
            });
            if (inserted.totalPages > 0) return inserted;
            const done = await deps.store.completeRun(tx, runId);
            await auditRunEnd(deps, tx, done);
            return done;
        });
        deps.logger.info("Scoring run started", { runId, triggeredBy: run.triggeredBy, totalClients: run.totalClients, totalPages: run.totalPages });
    }
    if (run.status === "Running") {
        const pages = Array.from({ length: run.totalPages }, (_, i) => i + 1);
        await deps.sendPages(runId, pages, { requestId: message.requestId });
    }
    return run;
}

/** Model result for each client, with the client's previous score (from an earlier run). */
function scoreClients(clients, previous, deps) {
    return clients.map((client) => {
        const result = deps.scoreClient(client.features);
        return {
            ...client,
            riskScore: roundScore(result.riskScore),
            riskLevel: result.riskLevel,
            topFactors: result.topFactors,
            modelVersion: result.modelVersion,
            previous: previous.get(client.clientId) || null,
        };
    });
}

/** The row to insert. High clients list their top factors as plain-language reasons. */
function scoreRow(run, client) {
    const high = client.riskLevel === "High";
    const reasoning = (high && client.reasoning) || {};
    return {
        clientId: client.clientId,
        runId: run.runId,
        assignedAgentId: client.assignedAgentId,
        riskScore: client.riskScore,
        riskLevel: client.riskLevel,
        previousRiskLevel: client.previous ? client.previous.riskLevel : null,
        basedOnAccountCount: client.basedOnAccountCount,
        topFactors: client.topFactors,
        reasons: high ? client.topFactors.map((f) => f.label) : null,
        suggestedActions: reasoning.suggestedActions || null,
        modelVersion: client.modelVersion,
        reasoning: reasoning.reasoning || null,
        reasoningGeneratedAt: reasoning.reasoningGeneratedAt || null,
        reasoningReasons: reasoning.reasoningReasons || null,
        reasoningRiskScore: reasoning.reasoningRiskScore ?? null,
        reasoningModel: reasoning.reasoningModel || null,
        reasoningReused: reasoning.reasoningReused ?? null,
    };
}

async function writeScore(deps, tx, run, client) {
    const row = await deps.store.insertScore(tx, scoreRow(run, client));
    if (!row) return null; // this run already scored the client (it moved between pages)
    const agentId = agentFor(run);
    await deps.writeAudit(tx, {
        crudAction: "Create",
        entityId: client.clientId,
        afterValue: {
            scoreId: row.scoreId,
            runId: run.runId,
            riskScore: row.riskScore,
            riskLevel: row.riskLevel,
            basedOnAccountCount: row.basedOnAccountCount,
            modelVersion: row.modelVersion,
            triggeredBy: run.triggeredBy,
            ...(row.riskLevel === "Unscored" ? { reason: client.unscoredReason || UNSCORED_REASON } : {}),
        },
        agentId,
    });
    const changed = row.previousRiskLevel !== null && row.previousRiskLevel !== row.riskLevel;
    if (changed) {
        await deps.writeAudit(tx, {
            crudAction: "Update",
            entityId: client.clientId,
            attributeName: "riskLevel",
            beforeValue: { riskLevel: row.previousRiskLevel },
            afterValue: { riskLevel: row.riskLevel, basedOnAccountCount: row.basedOnAccountCount, triggeredBy: run.triggeredBy, runId: run.runId },
            agentId,
        });
    }
    if (row.riskLevel === "High") {
        await deps.writeAudit(tx, {
            crudAction: "Update",
            entityId: client.clientId,
            attributeName: "reasoning",
            afterValue: {
                scoreId: row.scoreId,
                modelVersion: row.modelVersion,
                reasoningModel: row.reasoningModel,
                selectedReasons: client.topFactors.map((f) => f.feature),
                reasoningGeneratedAt: row.reasoningGeneratedAt,
                reasoningReused: row.reasoningReused,
                ...(client.reasoning && client.reasoning.cause ? { generatedBecause: client.reasoning.cause } : {}),
                ...(client.reasoning && client.reasoning.failed ? { bedrockFailed: true } : {}),
            },
            agentId,
        });
    }
    return { row, changed };
}

async function scorePage(message, deps) {
    const run = await deps.store.findRun(deps.db, message.runId);
    if (!run) throw new UnknownRunError(message.runId);

    const done = await deps.store.findPage(deps.db, run.runId, message.page);
    if (done) {
        deps.logger.info("Scoring page already done", { runId: run.runId, page: message.page });
        return finish(deps, run, message.page, true, await deps.store.scoresForRun(deps.db, run.runId, done.clientIds));
    }

    const { clients } = await gatherPage({ page: message.page, pageSize: PAGE_SIZE, clientId: run.clientId, asOf: run.asOf }, deps.sources);
    const clientIds = clients.map((c) => c.clientId);
    const previous = await deps.store.previousScores(deps.db, clientIds, run.runId);
    const scored = scoreClients(clients, previous, deps);
    const reasoning = await deps.reasoner.prepare(scored, run);
    for (const client of scored) client.reasoning = reasoning.get(client.clientId) || null;

    const saved = await deps.withTransaction(async (tx) => {
        if (!(await deps.store.insertPage(tx, run.runId, message.page, clientIds))) return null;
        const scores = [];
        let changes = 0;
        for (const client of scored) {
            const written = await writeScore(deps, tx, run, client);
            if (!written) continue;
            scores.push(written.row);
            if (written.changed) changes += 1;
        }
        const totals = await deps.store.addPageToRun(tx, run.runId, { clients: scores.length, changes });
        if (totals.pagesDone >= totals.totalPages) {
            const finished = await deps.store.completeRun(tx, run.runId);
            if (finished) await auditRunEnd(deps, tx, finished);
        }
        return { scores, changes };
    });
    if (!saved) {
        deps.logger.info("Scoring page finished by another delivery", { runId: run.runId, page: message.page });
        return finish(deps, run, message.page, true, await deps.store.scoresForRun(deps.db, run.runId, clientIds));
    }

    const levels = saved.scores.reduce((count, s) => ({ ...count, [s.riskLevel]: (count[s.riskLevel] || 0) + 1 }), {});
    deps.logger.info("Scoring page done", { runId: run.runId, page: message.page, clients: saved.scores.length, riskLevelChanges: saved.changes, levels });
    return finish(deps, run, message.page, false, saved.scores);
}

/** Step 5, after the scores committed: follow-up tasks for High clients still without one. */
async function finish(deps, run, page, alreadyDone, scores) {
    const tasks = await deps.tasks.followUp(scores, run);
    const byScore = new Map(tasks.map((t) => [t.scoreId, t]));
    const withTasks = scores.map((s) => (byScore.has(s.scoreId) ? { ...s, taskId: byScore.get(s.scoreId).taskId, taskCreated: byScore.get(s.scoreId).created } : s));
    return { run, page, alreadyDone, scores: withTasks, tasks };
}

/** The real dependencies, created once per Lambda container. Tests pass their own. */
function defaultDeps() {
    // Sub-path imports (not the @crm/shared index) so esbuild bundles only what is used.
    const { query, withTransaction } = require("@crm/shared/db");
    const { writeAudit } = require("@crm/shared/audit");
    const { createSources } = require("./signals");
    const { createPageQueue } = require("./queue");
    const { createReasoner } = require("./reasoning");
    const { createTaskCreator } = require("./tasks");
    const store = require("./store");
    return {
        db: { query },
        withTransaction,
        writeAudit,
        store,
        sources: createSources(),
        scoreClient: require("./model/score").scoreClient,
        reasoner: createReasoner(),
        tasks: createTaskCreator({ store, withTransaction, writeAudit }),
        sendPages: createPageQueue(),
        now: Date.now,
        logger: defaultLogger,
    };
}

module.exports = { startRun, scorePage, defaultDeps, UnknownRunError, PAGE_SIZE, SYSTEM_AGENT, UNSCORED_REASON };
