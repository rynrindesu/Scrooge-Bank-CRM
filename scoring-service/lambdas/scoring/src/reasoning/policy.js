"use strict";

/**
 * When a High client gets new reasoning, and when the last one is reused (IDT-76).
 *
 * Reasoning is reused for up to REASONING_TTL_DAYS (default 7). New reasoning is generated
 * only if one of these is true, checked in this order (the first one is recorded as the cause):
 *   - the client has no reasoning yet
 *   - the reasoning is older than REASONING_TTL_DAYS
 *   - it was written by another model (e.g. stub text from before Bedrock was switched on)
 *   - the client was not High in the previous run (a new High episode)
 *   - the selected reasons differ from the ones the reasoning was based on
 *   - the risk score moved by more than REASONING_SCORE_DELTA (default 10, in points out of 100)
 *     since the reasoning was generated
 *   - the run is an Admin recalculation (IDT-75)
 * Otherwise the previous reasoning is copied onto the new score row, keeping its original
 * reasoningGeneratedAt.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS = Object.freeze({ ttlDays: 7, scoreDelta: 10 });

const CAUSES = Object.freeze({
    NONE_YET: "no reasoning yet",
    EXPIRED: "reasoning older than REASONING_TTL_DAYS",
    MODEL_CHANGED: "reasoning written by another model",
    NEW_EPISODE: "new High episode",
    REASONS_CHANGED: "selected reasons changed",
    SCORE_MOVED: "risk score moved more than REASONING_SCORE_DELTA",
    ADMIN: "Admin recalculation",
});

/** REASONING_TTL_DAYS and REASONING_SCORE_DELTA, or the defaults. Bad values fail at start-up. */
function reasoningSettings(env = process.env) {
    const read = (name, fallback) => {
        const raw = env[name];
        if (raw === undefined || String(raw).trim() === "") return fallback;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number, 0 or more`);
        return value;
    };
    return { ttlDays: read("REASONING_TTL_DAYS", DEFAULTS.ttlDays), scoreDelta: read("REASONING_SCORE_DELTA", DEFAULTS.scoreDelta) };
}

const sameReasons = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

/** Whether the previous row's reasoning is still young enough to keep (also used when Bedrock fails). */
function withinWindow(previous, nowMs, ttlDays) {
    return Boolean(previous && previous.reasoning && previous.reasoningGeneratedAt)
        && nowMs - Date.parse(previous.reasoningGeneratedAt) <= ttlDays * DAY_MS;
}

/**
 * @param {{ riskScore: number, reasonKeys: string[] }} current   today's High score
 * @param {object|null} previous   the client's previous score row (with its reasoning fields)
 * @param {string} [model]          the model that would write new reasoning (writer.modelId)
 * @returns {{ generate: boolean, cause: string|null }}
 */
function reasoningDecision({ current, previous, triggeredBy, nowMs, model, ttlDays = DEFAULTS.ttlDays, scoreDelta = DEFAULTS.scoreDelta }) {
    const generate = (cause) => ({ generate: true, cause });
    if (!previous || !previous.reasoning) return generate(CAUSES.NONE_YET);
    if (!withinWindow(previous, nowMs, ttlDays)) return generate(CAUSES.EXPIRED);
    if (model && previous.reasoningModel !== model) return generate(CAUSES.MODEL_CHANGED);
    if (previous.riskLevel !== "High") return generate(CAUSES.NEW_EPISODE);
    if (!sameReasons(previous.reasoningReasons, current.reasonKeys)) return generate(CAUSES.REASONS_CHANGED);
    if (Math.abs(current.riskScore - previous.reasoningRiskScore) * 100 > scoreDelta) return generate(CAUSES.SCORE_MOVED);
    if (triggeredBy === "Admin") return generate(CAUSES.ADMIN);
    return { generate: false, cause: null };
}

module.exports = { reasoningDecision, reasoningSettings, withinWindow, CAUSES, DEFAULTS };
