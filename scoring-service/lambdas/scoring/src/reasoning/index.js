"use strict";

/**
 * AI-generated risk reasoning for High-risk clients (Feature 4, IDT-76).
 *
 *   prepare(scored, run) -> Map clientId -> reasoning fields, for High clients only
 *
 * Runs before the page's transaction (no network call holds a database transaction open).
 * For each High client, policy.js decides between new reasoning (a Bedrock call) and reusing the
 * previous row's. Reasoning fields:
 *   { reasoning, suggestedActions, reasoningGeneratedAt, reasoningReasons, reasoningRiskScore,
 *     reasoningModel, reasoningReused, cause, failed }
 *
 * If Bedrock fails: keep the previous reasoning if it is still within REASONING_TTL_DAYS
 * (reasoningReused = true), otherwise leave the reasoning empty. Either way the score is still
 * saved, and the error is logged (by client id and error name only, never the prompt or reply).
 * Low, Med and Unscored clients never get reasoning, and never cost a call.
 */

const { reasoningDecision, reasoningSettings, withinWindow } = require("./policy");
const { createWriter, factsFor } = require("./writer");
const { logger: defaultLogger } = require("../logger");

const CONCURRENCY = 4; // Bedrock calls at a time, per page

const EMPTY = Object.freeze({
    reasoning: null,
    suggestedActions: null,
    reasoningGeneratedAt: null,
    reasoningReasons: null,
    reasoningRiskScore: null,
    reasoningModel: null,
    reasoningReused: null,
});

function copyOf(previous) {
    return {
        reasoning: previous.reasoning,
        suggestedActions: previous.suggestedActions,
        reasoningGeneratedAt: previous.reasoningGeneratedAt,
        reasoningReasons: previous.reasoningReasons,
        reasoningRiskScore: previous.reasoningRiskScore,
        reasoningModel: previous.reasoningModel,
        reasoningReused: true,
    };
}

/** Runs fn over items, at most `limit` at a time. */
async function inBatches(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

function createReasoner({ writer = createWriter(), settings = reasoningSettings(), now = Date.now, logger = defaultLogger } = {}) {
    async function forClient(client, run) {
        const nowMs = now();
        const reasonKeys = client.topFactors.map((f) => f.feature);
        const decision = reasoningDecision({
            current: { riskScore: client.riskScore, reasonKeys },
            previous: client.previous,
            triggeredBy: run.triggeredBy,
            nowMs,
            model: writer.modelId,
            ...settings,
        });
        if (!decision.generate) return { ...copyOf(client.previous), cause: null, failed: false };
        try {
            const { reasoning, suggestedActions } = await writer.write(factsFor(client));
            return {
                reasoning,
                suggestedActions,
                reasoningGeneratedAt: new Date(nowMs).toISOString(),
                reasoningReasons: reasonKeys,
                reasoningRiskScore: client.riskScore,
                reasoningModel: writer.modelId,
                reasoningReused: false,
                cause: decision.cause,
                failed: false,
            };
        } catch (err) {
            const keep = withinWindow(client.previous, nowMs, settings.ttlDays);
            logger.error("Risk reasoning could not be generated", {
                clientId: client.clientId,
                runId: run.runId,
                cause: decision.cause,
                errorName: err.name,
                causeName: err.cause && err.cause.name,
                keptPrevious: keep,
            });
            return keep ? { ...copyOf(client.previous), cause: decision.cause, failed: true } : { ...EMPTY, cause: decision.cause, failed: true };
        }
    }

    return {
        modelId: writer.modelId,
        async prepare(scored, run) {
            const high = scored.filter((c) => c.riskLevel === "High");
            const results = await inBatches(high, CONCURRENCY, (client) => forClient(client, run));
            return new Map(high.map((client, i) => [client.clientId, results[i]]));
        },
    };
}

module.exports = { createReasoner, CONCURRENCY };
