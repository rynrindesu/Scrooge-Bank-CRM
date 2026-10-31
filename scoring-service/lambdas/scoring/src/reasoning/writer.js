"use strict";

/**
 * Writes the reasoning and suggested actions for one High-risk client (IDT-76).
 *
 *   write(facts) -> { reasoning, suggestedActions }
 *
 * facts: { riskScore, basedOnAccountCount, reasons: [label], signals: { daysSinceLastTransaction,
 * frequencyTrend, balanceTrend, failureRate, complaintCount } }. Only these numbers and the
 * model's reason labels are sent: never a client id, name or any other personal detail.
 *
 * REASONING_SOURCE picks the writer:
 * - bedrock: Amazon Bedrock (Converse API) with BEDROCK_MODEL_ID.
 * - stub:    fixed sentences built from the reasons; no AWS call and no cost (local runs, demos).
 */

const { BedrockRuntimeClient, ConverseCommand } = require("@aws-sdk/client-bedrock-runtime");

// On demand in ap-southeast-1 (no cross-region profile). Model access must be enabled in the
// account first (Bedrock console, one-time Marketplace agreement); see README.
// Newer models (e.g. anthropic.claude-sonnet-5) need model access enabled first.
const DEFAULT_MODEL_ID = "anthropic.claude-3-haiku-20240307-v1:0";
const TIMEOUT_MS = 30000;
const MAX_REASONING = 1200;
const MAX_ACTIONS = 3;
const MAX_ACTION = 200;

const SYSTEM_PROMPT = [
    "You explain churn-risk scores to relationship managers at a retail bank.",
    "Use only the facts you are given. Do not invent events, products, rates or amounts.",
    'Reply with one JSON object and nothing else: {"reasoning": string, "suggestedActions": [string]}.',
    "reasoning: 2 or 3 plain-English sentences on why this client looks likely to leave, based on the reasons and signals.",
    "suggestedActions: 2 or 3 short, concrete next steps the manager can take, each under 20 words. Advisory only: no promises to the client.",
].join("\n");

class ReasoningError extends Error {
    constructor(message, cause) {
        super(message);
        this.name = "ReasoningError";
        if (cause) this.cause = cause;
    }
}

function round(value, places = 2) {
    return Math.round(value * 10 ** places) / 10 ** places;
}

/** The facts sent to the model, for one scored client. */
function factsFor(client) {
    const f = client.features;
    return {
        riskScore: Math.round(client.riskScore * 100),
        basedOnAccountCount: client.basedOnAccountCount,
        reasons: client.topFactors.map((t) => t.label),
        signals: {
            daysSinceLastTransaction: Math.round(f.days_since_last_txn),
            frequencyTrend: round(f.txn_frequency_trend),
            balanceTrend: round(f.net_flow_trend),
            failureRate: round(f.failed_txn_rate),
            complaintCount: f.complaint_count_90d,
        },
    };
}

/** { reasoning, suggestedActions } from the model's reply, or a ReasoningError. */
function parseReply(text) {
    const start = typeof text === "string" ? text.indexOf("{") : -1;
    const end = typeof text === "string" ? text.lastIndexOf("}") : -1;
    if (start === -1 || end <= start) throw new ReasoningError("The reasoning reply had no JSON object");
    let body;
    try {
        body = JSON.parse(text.slice(start, end + 1));
    } catch (cause) {
        throw new ReasoningError("The reasoning reply was not valid JSON", cause);
    }
    const reasoning = typeof body.reasoning === "string" ? body.reasoning.trim() : "";
    const actions = Array.isArray(body.suggestedActions)
        ? body.suggestedActions.filter((a) => typeof a === "string" && a.trim() !== "").map((a) => a.trim())
        : [];
    if (reasoning === "" || reasoning.length > MAX_REASONING) throw new ReasoningError("The reasoning was empty or too long");
    if (actions.length === 0 || actions.some((a) => a.length > MAX_ACTION)) throw new ReasoningError("The suggested actions were missing or too long");
    return { reasoning, suggestedActions: actions.slice(0, MAX_ACTIONS) };
}

function createBedrockWriter({ modelId = DEFAULT_MODEL_ID, client } = {}) {
    const bedrock = client || new BedrockRuntimeClient({ maxAttempts: 2 });
    return {
        modelId,
        async write(facts) {
            let response;
            try {
                response = await bedrock.send(new ConverseCommand({
                    modelId,
                    system: [{ text: SYSTEM_PROMPT }],
                    messages: [{ role: "user", content: [{ text: JSON.stringify(facts) }] }],
                    // No temperature: newer Claude models on Bedrock reject it.
                    inferenceConfig: { maxTokens: 500 },
                }), { abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
            } catch (cause) {
                throw new ReasoningError("Bedrock did not answer", cause);
            }
            const content = response && response.output && response.output.message && response.output.message.content;
            const text = Array.isArray(content) ? content.map((c) => c.text || "").join("") : "";
            return parseReply(text);
        },
    };
}

function createStubWriter() {
    return {
        modelId: "stub",
        async write(facts) {
            return {
                reasoning: `Churn risk is ${facts.riskScore}/100, mainly because: ${facts.reasons.join("; ").toLowerCase() || "several weak signals"}.`,
                suggestedActions: ["Call the client to review their recent account activity", "Discuss products that fit their current needs"],
            };
        },
    };
}

/** The writer for REASONING_SOURCE (default bedrock). */
function createWriter({ source = process.env.REASONING_SOURCE || "bedrock", modelId = process.env.BEDROCK_MODEL_ID || DEFAULT_MODEL_ID, client } = {}) {
    if (source === "stub") return createStubWriter();
    if (source === "bedrock") return createBedrockWriter({ modelId, client });
    throw new Error("REASONING_SOURCE must be bedrock or stub");
}

module.exports = { createWriter, createBedrockWriter, createStubWriter, factsFor, parseReply, ReasoningError, DEFAULT_MODEL_ID, SYSTEM_PROMPT };
