"use strict";
/**
 * Runs one scoring run locally, so the Churn Risk page has scores to show without AWS.
 * The real Lambda code, with one difference: the run's pages are scored here, one after
 * another, instead of being queued on crm-scoring-queue (there is no SQS locally).
 *
 *   npm run run-local --workspace crm-scoring
 *
 * Uses .env (copy .env.example). For the frontend, point it at the database the local
 * services use (DB_PORT=5432), and with SIGNALS_SOURCE=stub set STUB_ASSIGNED_AGENT_ID to
 * your own userId (shown under your name in the app) so the clients appear on your page.
 * The mock bank's clients must exist in client-service for their names to show: see the
 * README ("Local run"). Prints the risk levels per page, never client details.
 */
const { closePool } = require("@crm/shared");
const { startRun, scorePage, defaultDeps } = require("../src/run");
const { logger } = require("../src/logger");

async function main() {
    const deps = defaultDeps();
    const pages = [];
    deps.sendPages = async (runId, numbers) => {
        for (const page of numbers) pages.push({ type: "page", runId, page });
    };
    // A fresh message id per call, so every local run is a new run (like a new SQS message).
    await startRun({ type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null }, { messageId: `local-${Date.now()}` }, deps);
    for (const message of pages) {
        const { scores } = await scorePage(message, deps);
        const levels = {};
        for (const score of scores) levels[score.riskLevel] = (levels[score.riskLevel] || 0) + 1;
        logger.info("Local scoring page done", { page: message.page, clients: scores.length, levels });
    }
}

main()
    .catch((err) => {
        logger.error("Local scoring run failed", { errorName: err.name, messageHint: err.message });
        process.exitCode = 1;
    })
    .finally(() => closePool());
