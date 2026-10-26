"use strict";

/**
 * Follow-up task for each High-risk client (Feature 4, IDT-77).
 *
 *   followUp(scores, run) -> [{ scoreId, taskId, created }]
 *
 * Called only after the page's client_risk_score rows and their audit rows have committed.
 * For each High score without a recorded task:
 *   POST {INTERACTION_SERVICE_URL}/api/tasks   (callService, scoring service token)
 *   Idempotency-Key: churnTaskKey(clientId, runDate), a UUID v5 of "churn-<clientId>-<runDate>"
 *   Body: { clientId, assignedAgentId, priority: "High", dueDate, notes, newHighEpisode }
 *     notes           the reasons, reasoning and suggested actions on the score row (new or reused)
 *     newHighEpisode  true when the client was not High in the previous run
 * interaction-service answers 201 { created: true, ... } with a new System task, or
 * 200 { created: false, ... } with the client's existing task when its cooldown applies.
 * Both are recorded the same way: the taskId on the score row and one audit entry, in one
 * transaction. scoring never writes to the interactions schema.
 *
 * runDate is the run's UTC date from scoring_run (set when the run's message was first handled),
 * not the clock, so a page retried after midnight sends the same key and creates no second task.
 *
 * TASK_MODE: api (call interaction-service) or off (skip, until interaction-service is deployed).
 * A failed call fails the page after trying every client, so SQS retries it; the scores are
 * already saved, and clients whose task was recorded are not asked again.
 */

const { callService: sharedCallService } = require("@crm/shared/http-client");
const { uuidV5 } = require("./ids");
const { logger: defaultLogger } = require("./logger");

const DUE_IN_DAYS = 2; // the same default interaction-service gives agent follow-ups
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = ["api", "off"];

class TaskCreationError extends Error {
    constructor(message, failures) {
        super(message);
        this.name = "TaskCreationError";
        this.failures = failures;
    }
}

/** The Idempotency-Key for a client's churn task on one run date (STD: UUIDs only). */
function churnTaskKey(clientId, runDate) {
    return uuidV5(`churn-${clientId}-${runDate}`);
}

function dueDateFor(runDate) {
    return new Date(Date.parse(`${runDate}T00:00:00Z`) + DUE_IN_DAYS * DAY_MS).toISOString().slice(0, 10);
}

/** The task notes: what the agent sees on the task. */
function taskNotes(score) {
    const lines = [`Churn risk High (${Math.round(score.riskScore * 100)}/100).`];
    if (score.reasons && score.reasons.length > 0) lines.push(`Reasons: ${score.reasons.join("; ")}.`);
    lines.push(score.reasoning ? `Reasoning: ${score.reasoning}` : "AI reasoning is not available for this score.");
    if (score.suggestedActions && score.suggestedActions.length > 0) {
        lines.push("Suggested actions:", ...score.suggestedActions.map((a) => `- ${a}`));
    }
    return lines.join("\n");
}

function requestFor(score, run) {
    return {
        body: {
            clientId: score.clientId,
            assignedAgentId: score.assignedAgentId,
            priority: "High",
            dueDate: dueDateFor(run.runDate),
            notes: taskNotes(score),
            newHighEpisode: score.previousRiskLevel !== "High",
        },
        idempotencyKey: churnTaskKey(score.clientId, run.runDate),
    };
}

/** { taskId, created } from interaction-service's answer. */
function readTaskResponse(response) {
    const data = response && response.data;
    const taskId = data && data.taskId;
    if (!(typeof taskId === "string" && UUID.test(taskId))) throw new Error("The task response had no valid taskId");
    const created = typeof data.created === "boolean" ? data.created : response.status === 201;
    return { taskId: taskId.toLowerCase(), created };
}

function createTaskCreator({
    mode = process.env.TASK_MODE || "off",
    env = process.env,
    callService = sharedCallService,
    store,
    withTransaction,
    writeAudit,
    logger = defaultLogger,
} = {}) {
    if (!MODES.includes(mode)) throw new Error("TASK_MODE must be api or off");
    const baseUrl = mode === "api" ? String(env.INTERACTION_SERVICE_URL || "").trim().replace(/\/+$/, "") : "";
    if (mode === "api" && !baseUrl) throw new Error("INTERACTION_SERVICE_URL is not set (TASK_MODE=api)");

    async function forScore(score, run) {
        const { body, idempotencyKey } = requestFor(score, run);
        const response = await callService(`${baseUrl}/api/tasks`, { method: "POST", body, idempotencyKey });
        const { taskId, created } = readTaskResponse(response);
        await withTransaction(async (tx) => {
            if (!(await store.recordTask(tx, score.scoreId, { taskId, created }))) return; // recorded by another delivery
            await writeAudit(tx, {
                crudAction: "Update",
                entityId: score.clientId,
                attributeName: "followUpTask",
                afterValue: {
                    taskId,
                    created,
                    assignedAgentId: score.assignedAgentId,
                    newHighEpisode: body.newHighEpisode,
                    triggerReason: "High churn risk",
                    scoreId: score.scoreId,
                    runId: run.runId,
                },
                agentId: run.requestedBy || "system:scoring",
            });
        });
        return { scoreId: score.scoreId, taskId, created };
    }

    return {
        mode,
        async followUp(scores, run) {
            const pending = scores.filter((s) => s.riskLevel === "High" && !s.taskId);
            if (mode === "off") {
                if (pending.length > 0) logger.info("Follow-up tasks skipped (TASK_MODE=off)", { runId: run.runId, highClients: pending.length });
                return [];
            }
            const results = [];
            const failures = [];
            for (const score of pending) {
                try {
                    results.push(await forScore(score, run));
                } catch (err) {
                    // Client id and error name only: other services' messages could hold client details.
                    logger.error("Follow-up task could not be created", { runId: run.runId, clientId: score.clientId, errorName: err.name, code: err.code });
                    failures.push({ clientId: score.clientId, errorName: err.name });
                }
            }
            if (failures.length > 0) throw new TaskCreationError(`${failures.length} follow-up task(s) could not be created`, failures);
            const created = results.filter((r) => r.created).length;
            logger.info("Follow-up tasks done", { runId: run.runId, created, existing: results.length - created });
            return results;
        },
    };
}

module.exports = { createTaskCreator, churnTaskKey, taskNotes, dueDateFor, readTaskResponse, TaskCreationError, MODES };
