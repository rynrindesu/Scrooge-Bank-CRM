"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reasoningDecision, reasoningSettings, CAUSES } = require("../src/reasoning/policy");
const { createBedrockWriter, createWriter, factsFor, parseReply, ReasoningError, DEFAULT_MODEL_ID } = require("../src/reasoning/writer");
const { CONCURRENCY } = require("../src/reasoning");
const { startRun, scorePage } = require("../src/run");
const { makeDeps, makeReasoner, steady, quiet, client, silent, T0 } = require("./helpers");

const DAY = 24 * 60 * 60 * 1000;
const KEYS = ["days_since_last_txn", "txn_frequency_trend"];
const fresh = (over = {}) => ({
    riskLevel: "High",
    reasoning: "Old reasoning.",
    suggestedActions: ["Old action"],
    reasoningGeneratedAt: new Date(T0 - 2 * DAY).toISOString(),
    reasoningReasons: [...KEYS],
    reasoningRiskScore: 0.9,
    reasoningModel: "anthropic.claude-sonnet-5",
    reasoningReused: false,
    ...over,
});
const decide = (over = {}) => reasoningDecision({
    current: { riskScore: 0.9, reasonKeys: [...KEYS].reverse() },
    previous: fresh(),
    triggeredBy: "Scheduled",
    nowMs: T0,
    model: "anthropic.claude-sonnet-5",
    ttlDays: 7,
    scoreDelta: 10,
    ...over,
});

/** A fake Bedrock writer that records every call. */
function recordingWriter(reply = async () => ({ reasoning: "New reasoning.", suggestedActions: ["New action"] })) {
    const calls = [];
    return { calls, modelId: "test-model", async write(facts) { calls.push(facts); return reply(facts); } };
}

// ---------- the reuse rule ----------

test("reuse rule: each condition alone triggers new reasoning", () => {
    assert.deepEqual(decide({ previous: null }), { generate: true, cause: CAUSES.NONE_YET });
    assert.deepEqual(decide({ previous: fresh({ reasoning: null }) }), { generate: true, cause: CAUSES.NONE_YET });
    assert.deepEqual(decide({ previous: fresh({ reasoningGeneratedAt: new Date(T0 - 7 * DAY - 1).toISOString() }) }), { generate: true, cause: CAUSES.EXPIRED });
    assert.deepEqual(decide({ previous: fresh({ reasoningModel: "stub" }), model: "anthropic.claude-3-haiku-20240307-v1:0" }), { generate: true, cause: CAUSES.MODEL_CHANGED });
    assert.deepEqual(decide({ previous: fresh({ riskLevel: "Med" }) }), { generate: true, cause: CAUSES.NEW_EPISODE });
    assert.deepEqual(decide({ current: { riskScore: 0.9, reasonKeys: ["failed_txn_rate"] } }), { generate: true, cause: CAUSES.REASONS_CHANGED });
    assert.deepEqual(decide({ current: { riskScore: 0.7999, reasonKeys: KEYS } }), { generate: true, cause: CAUSES.SCORE_MOVED });
    assert.deepEqual(decide({ triggeredBy: "Admin" }), { generate: true, cause: CAUSES.ADMIN });
});

test("reuse rule: nothing triggers when every condition is false", () => {
    assert.deepEqual(decide(), { generate: false, cause: null });
    // Exactly 7 days old and exactly 10 points: still within the limits.
    assert.deepEqual(decide({ previous: fresh({ reasoningGeneratedAt: new Date(T0 - 7 * DAY).toISOString() }), current: { riskScore: 0.8, reasonKeys: KEYS } }), { generate: false, cause: null });
});

test("settings: REASONING_TTL_DAYS and REASONING_SCORE_DELTA are configurable", () => {
    assert.deepEqual(reasoningSettings({}), { ttlDays: 7, scoreDelta: 10 });
    assert.deepEqual(reasoningSettings({ REASONING_TTL_DAYS: "3", REASONING_SCORE_DELTA: "5.5" }), { ttlDays: 3, scoreDelta: 5.5 });
    assert.throws(() => reasoningSettings({ REASONING_TTL_DAYS: "a week" }), /REASONING_TTL_DAYS/);
    assert.throws(() => reasoningSettings({ REASONING_SCORE_DELTA: "-1" }), /REASONING_SCORE_DELTA/);
    assert.deepEqual(decide({ ttlDays: 1 }), { generate: true, cause: CAUSES.EXPIRED });
    assert.deepEqual(decide({ scoreDelta: 0, current: { riskScore: 0.91, reasonKeys: KEYS } }), { generate: true, cause: CAUSES.SCORE_MOVED });
});

// ---------- the writer ----------

test("writer: Bedrock gets the Converse request with only signals and reason labels, never client details", async () => {
    const sent = [];
    const writer = createBedrockWriter({
        client: { send: async (command) => { sent.push(command.input); return { output: { message: { content: [{ text: 'Sure: {"reasoning":" Activity dropped. ","suggestedActions":["Call them","Review fees","Check needs","Extra"]}' }] } } }; } },
    });
    const scored = { clientId: client(1).clientId, riskScore: 0.8765, basedOnAccountCount: 2, topFactors: [{ feature: "days_since_last_txn", label: "No recent transactions", contribution: 1 }],
        features: { days_since_last_txn: 41.6, txn_frequency_trend: 0.123, net_flow_trend: -1.5, failed_txn_rate: 0.25, complaint_count_90d: 1 } };
    const facts = factsFor(scored);
    assert.deepEqual(facts, { riskScore: 88, basedOnAccountCount: 2, reasons: ["No recent transactions"], signals: { daysSinceLastTransaction: 42, frequencyTrend: 0.12, balanceTrend: -1.5, failureRate: 0.25, complaintCount: 1 } });

    const out = await writer.write(facts);
    assert.deepEqual(out, { reasoning: "Activity dropped.", suggestedActions: ["Call them", "Review fees", "Check needs"] });
    assert.equal(sent[0].modelId, DEFAULT_MODEL_ID);
    assert.doesNotMatch(JSON.stringify(sent[0]), new RegExp(client(1).clientId));
    assert.equal(JSON.parse(sent[0].messages[0].content[0].text).riskScore, 88);
});

test("writer: a failed call or an unusable reply is a ReasoningError", async () => {
    const down = createBedrockWriter({ client: { send: async () => { throw Object.assign(new Error("throttled"), { name: "ThrottlingException" }); } } });
    await assert.rejects(down.write({}), (err) => err instanceof ReasoningError && err.cause.name === "ThrottlingException");
    for (const text of ["no json here", "{not json}", '{"reasoning":"","suggestedActions":["a"]}', '{"reasoning":"ok","suggestedActions":[]}', `{"reasoning":"${"x".repeat(1201)}","suggestedActions":["a"]}`]) {
        assert.throws(() => parseReply(text), ReasoningError);
    }
    assert.equal(createWriter({ source: "stub" }).modelId, "stub");
    assert.throws(() => createWriter({ source: "openai" }), /REASONING_SOURCE/);
});

// ---------- in a scoring run ----------

const highAndLow = () => ({ clients: [client(1), client(2), { ...client(3), accountIds: [] }], signals: { [client(1).clientId]: quiet(), [client(2).clientId]: steady() } });

async function runOnce(deps, message = { type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null }) {
    const run = await startRun(message, { messageId: `m-${Math.random()}` }, deps);
    const result = await scorePage({ type: "page", runId: run.runId, page: 1 }, deps);
    return { run, scores: result.scores };
}

test("run: only High clients get reasoning; Low and Unscored never call Bedrock", async () => {
    const writer = recordingWriter();
    const deps = makeDeps({ ...highAndLow(), reasoner: makeReasoner({ writer }) });
    const { scores } = await runOnce(deps);
    const [high, low, unscored] = scores;

    assert.deepEqual([high.riskLevel, low.riskLevel, unscored.riskLevel], ["High", "Low", "Unscored"]);
    assert.equal(writer.calls.length, 1);
    assert.equal(high.reasoning, "New reasoning.");
    assert.deepEqual(high.suggestedActions, ["New action"]);
    assert.equal(high.reasoningGeneratedAt, new Date(T0).toISOString());
    assert.deepEqual(high.reasoningReasons, high.topFactors.map((f) => f.feature));
    assert.equal(high.reasoningModel, "test-model");
    assert.equal(high.reasoningReused, false);
    for (const row of [low, unscored]) assert.deepEqual([row.reasoning, row.suggestedActions, row.reasoningReused], [null, null, null]);

    const audit = deps.audit.filter((a) => a.attributeName === "reasoning");
    assert.equal(audit.length, 1, "one reasoning entry, for the High client");
    assert.deepEqual(audit[0].afterValue, {
        scoreId: high.scoreId, modelVersion: "churn-lr-v1", reasoningModel: "test-model", selectedReasons: high.reasoningReasons,
        reasoningGeneratedAt: high.reasoningGeneratedAt, reasoningReused: false, generatedBecause: CAUSES.NONE_YET,
    });
});

test("run: the next night reuses the reasoning and keeps its original reasoningGeneratedAt", async () => {
    const writer = recordingWriter();
    let now = T0;
    const deps = makeDeps({ ...highAndLow(), reasoner: makeReasoner({ writer, now: () => now }) });
    const first = (await runOnce(deps)).scores[0];
    now = T0 + DAY;
    const second = (await runOnce(deps)).scores[0];

    assert.equal(writer.calls.length, 1, "no second Bedrock call");
    assert.equal(second.reasoningReused, true);
    assert.equal(second.reasoning, first.reasoning);
    assert.deepEqual(second.suggestedActions, first.suggestedActions);
    assert.equal(second.reasoningGeneratedAt, first.reasoningGeneratedAt);
    assert.notEqual(second.scoreId, first.scoreId, "every night still writes its own row");
    const audit = deps.audit.filter((a) => a.attributeName === "reasoning").at(-1).afterValue;
    assert.deepEqual([audit.reasoningReused, audit.reasoningGeneratedAt, audit.generatedBecause], [true, first.reasoningGeneratedAt, undefined]);
});

test("run: stub reasoning is replaced the first night Bedrock is switched on, not kept for 7 days", async () => {
    const writer = recordingWriter();
    writer.modelId = "stub";
    let now = T0;
    const deps = makeDeps({ ...highAndLow(), reasoner: makeReasoner({ writer, now: () => now }) });
    const first = (await runOnce(deps)).scores[0];
    assert.equal(first.reasoningModel, "stub");

    writer.modelId = "anthropic.claude-3-haiku-20240307-v1:0"; // REASONING_SOURCE switched to bedrock
    now = T0 + DAY;
    const second = (await runOnce(deps)).scores[0];
    assert.equal(writer.calls.length, 2, "new reasoning a day later, not after 7 days");
    assert.equal(second.reasoningModel, "anthropic.claude-3-haiku-20240307-v1:0");
    assert.equal(second.reasoningReused, false);
    const audit = deps.audit.filter((a) => a.attributeName === "reasoning").at(-1).afterValue;
    assert.equal(audit.generatedBecause, CAUSES.MODEL_CHANGED);
});

test("run: an Admin recalculation and an expired reasoning both call Bedrock again", async () => {
    const writer = recordingWriter();
    let now = T0;
    const deps = makeDeps({ ...highAndLow(), reasoner: makeReasoner({ writer, now: () => now }) });
    await runOnce(deps);
    await runOnce(deps, { type: "run", triggeredBy: "Admin", requestedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", clientId: null });
    assert.equal(writer.calls.length, 2);
    now = T0 + 8 * DAY;
    await runOnce(deps);
    assert.equal(writer.calls.length, 3);
    assert.equal(deps.audit.filter((a) => a.attributeName === "reasoning").at(-1).afterValue.generatedBecause, CAUSES.EXPIRED);
});

test("run: if Bedrock fails, recent reasoning is kept, otherwise it is left empty; the score is saved either way", async () => {
    let fail = false;
    const errors = [];
    const logger = { ...silent, error: (msg, meta) => errors.push({ msg, meta }) };
    const writer = recordingWriter(async () => {
        if (fail) throw new ReasoningError("Bedrock did not answer", Object.assign(new Error("x"), { name: "ThrottlingException" }));
        return { reasoning: "First reasoning.", suggestedActions: ["Act"] };
    });
    let now = T0;
    const deps = makeDeps({ ...highAndLow(), reasoner: makeReasoner({ writer, now: () => now, logger }) });
    const first = (await runOnce(deps)).scores[0];

    // Within the window, but an Admin run asks for new reasoning and Bedrock fails: keep the old one.
    fail = true;
    now = T0 + DAY;
    const kept = (await runOnce(deps, { type: "run", triggeredBy: "Admin", requestedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", clientId: null })).scores[0];
    assert.equal(kept.riskLevel, "High");
    assert.equal(kept.reasoning, "First reasoning.");
    assert.equal(kept.reasoningReused, true);
    assert.equal(kept.reasoningGeneratedAt, first.reasoningGeneratedAt);

    // Past the window: nothing to keep, so the reasoning is empty.
    now = T0 + 9 * DAY;
    const empty = (await runOnce(deps)).scores[0];
    assert.equal(empty.riskLevel, "High");
    assert.deepEqual([empty.reasoning, empty.suggestedActions, empty.reasoningGeneratedAt], [null, null, null]);
    assert.ok(empty.reasons.length > 0, "the plain-language reasons from the model are still there");

    assert.equal(errors.length, 2);
    assert.equal(errors[0].msg, "Risk reasoning could not be generated");
    assert.deepEqual([errors[0].meta.keptPrevious, errors[1].meta.keptPrevious], [true, false]);
    assert.equal(errors[0].meta.causeName, "ThrottlingException");
    assert.equal(deps.audit.filter((a) => a.attributeName === "reasoning").at(-1).afterValue.bedrockFailed, true);
});

test("run: at most CONCURRENCY Bedrock calls at a time", async () => {
    let active = 0;
    let peak = 0;
    const writer = recordingWriter(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return { reasoning: "R.", suggestedActions: ["A"] };
    });
    const clients = Array.from({ length: 10 }, (_, i) => client(i + 1));
    const deps = makeDeps({ clients, reasoner: makeReasoner({ writer }) }); // every client is quiet, so High
    await runOnce(deps);
    assert.equal(writer.calls.length, 10);
    assert.equal(peak, CONCURRENCY);
});
