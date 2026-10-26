"use strict";

/**
 * Pooled transaction signals per client (IDT-73).
 *
 *   getTransactionSignals([{ clientId, accountIds }])
 *     -> Map clientId -> { lastTransactionDate, recentCount, previousCount,
 *                          recentNetFlow, previousNetFlow, recentFailedCount }
 *
 * Only clients with at least one active account are asked about. Net flows arrive as decimal
 * strings and are returned as numbers (they only feed ratios). lastTransactionDate is an ISO
 * timestamp, or null when the client has no transactions.
 *
 * - api:  POST {TRANSACTION_SERVICE_URL}/api/transactions/signals
 *         Body: { windowDays, clients: [{ clientId, accountIds }] }, at most 100 clients.
 *         (transaction-service, scoring service token only; contract in AGENTS.md.)
 *         windowDays is WINDOW_DAYS: "recent" is the last 30 days, "previous" the 30 before.
 * - stub: fixtures/transaction-signals.json (TRANSACTION_SIGNALS_FIXTURE_PATH): synthetic signals
 *         for the mock bank's 20 clients. Dates are stored as days before the run, so the fixture
 *         never goes stale.
 *
 * Every requested client must come back; a missing one fails the page, so SQS retries it rather
 * than scoring the client on nothing.
 */

const fs = require("node:fs");
const path = require("node:path");
const { callService: sharedCallService } = require("@crm/shared/http-client");
const { SignalSourceError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { UUID, signalsMode, serviceBaseUrl, fixturePath, describeCause } = require("./config");

const SOURCE = "transactions";
const WINDOW_DAYS = 30;
const BATCH_SIZE = 100; // transaction-service rejects more than 100 clients
const MAX_REPORTED_PROBLEMS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "../../fixtures/transaction-signals.json");
const DECIMAL = /^-?\d+(\.\d+)?$/;
const COUNTS = ["recentCount", "previousCount", "recentFailedCount"];
const FLOWS = ["recentNetFlow", "previousNetFlow"];

/** De-duplicated, lowercase [{ clientId, accountIds }]; every ID must be a UUID. */
function checkClients(clients) {
    if (!Array.isArray(clients)) {
        throw new SignalSourceError(SOURCE, "invalid_request", "clients must be a list", undefined, [
            { index: null, field: "clients", issue: "must be a list" },
        ]);
    }
    const seen = new Map();
    clients.forEach((client, index) => {
        const ok = client && typeof client.clientId === "string" && UUID.test(client.clientId)
            && Array.isArray(client.accountIds) && client.accountIds.length > 0
            && client.accountIds.every((id) => typeof id === "string" && UUID.test(id));
        if (!ok) {
            throw new SignalSourceError(SOURCE, "invalid_request", "Every client needs a UUID and at least one account UUID", undefined, [
                { index, field: "clientId/accountIds", issue: "must be a UUID and a non-empty list of UUIDs" },
            ]);
        }
        seen.set(client.clientId.toLowerCase(), [...new Set(client.accountIds.map((id) => id.toLowerCase()))]);
    });
    return [...seen].map(([clientId, accountIds]) => ({ clientId, accountIds }));
}

/** One checked signal, or the problems with it. */
function readSignal(entry, index, report) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return report(index, "(entry)", "must be an object");
    let ok = true;
    const bad = (field, issue) => {
        ok = false;
        report(index, field, issue);
    };
    if (!(typeof entry.clientId === "string" && UUID.test(entry.clientId))) bad("clientId", "must be a valid UUID");
    const last = entry.lastTransactionDate;
    if (!(last === null || (typeof last === "string" && !Number.isNaN(Date.parse(last))))) bad("lastTransactionDate", "must be a timestamp or null");
    for (const field of COUNTS) if (!(Number.isInteger(entry[field]) && entry[field] >= 0)) bad(field, "must be a whole number, 0 or more");
    for (const field of FLOWS) if (!(typeof entry[field] === "string" && DECIMAL.test(entry[field]))) bad(field, "must be a decimal string");
    if (!ok) return null;
    return {
        clientId: entry.clientId.toLowerCase(),
        signal: {
            lastTransactionDate: last,
            recentCount: entry.recentCount,
            previousCount: entry.previousCount,
            recentNetFlow: Number(entry.recentNetFlow),
            previousNetFlow: Number(entry.previousNetFlow),
            recentFailedCount: entry.recentFailedCount,
        },
    };
}

/** Expected response: { items: [signal, ...] }. Returns Map clientId -> signal. */
function parseSignalsResponse(body) {
    const problems = [];
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
        return null;
    };
    const fail = () => {
        throw new SignalSourceError(SOURCE, "invalid_response", "The transaction signals response was not in the expected format", undefined, problems);
    };
    if (body === null || typeof body !== "object" || !Array.isArray(body.items)) {
        report(null, "items", "must be a list in the response body");
        fail();
    }
    const signals = new Map();
    body.items.forEach((entry, index) => {
        const read = readSignal(entry, index, report);
        if (!read) return;
        if (signals.has(read.clientId)) return report(index, "clientId", "appears more than once");
        signals.set(read.clientId, read.signal);
    });
    if (problems.length > 0) fail();
    return signals;
}

/** Fails when a requested client is missing; ignores clients nobody asked about. */
function pickRequested(requested, signals) {
    const missing = requested.filter((c) => !signals.has(c.clientId));
    if (missing.length > 0) {
        throw new SignalSourceError(SOURCE, "invalid_response", "Transaction signals are missing for some clients", undefined, [
            { index: null, field: "items", issue: `${missing.length} requested client(s) missing` },
        ]);
    }
    return new Map(requested.map((c) => [c.clientId, signals.get(c.clientId)]));
}

function createApiSource({ env = process.env, callService = sharedCallService, logger = defaultLogger } = {}) {
    const baseUrl = serviceBaseUrl(SOURCE, env, "TRANSACTION_SERVICE_URL", logger);
    return async function getTransactionSignals(clients) {
        const requested = checkClients(clients);
        const result = new Map();
        for (let i = 0; i < requested.length; i += BATCH_SIZE) {
            const batch = requested.slice(i, i + BATCH_SIZE);
            let response;
            try {
                response = await callService(`${baseUrl}/api/transactions/signals`, {
                    method: "POST",
                    body: { windowDays: WINDOW_DAYS, clients: batch },
                });
            } catch (cause) {
                logger.error("Transaction signals request failed", { source: SOURCE, kind: "unavailable", clientIdCount: batch.length, ...describeCause(cause) });
                throw new SignalSourceError(SOURCE, "unavailable", "The transaction signals request failed", cause);
            }
            let picked;
            try {
                picked = pickRequested(batch, parseSignalsResponse(response && response.data));
            } catch (err) {
                logger.error("Transaction signals response was not in the expected format", { source: SOURCE, kind: err.kind, problems: err.details });
                throw err;
            }
            for (const [clientId, signal] of picked) result.set(clientId, signal);
        }
        return result;
    };
}

/**
 * Fixture entries: { clientId, lastTransactionDaysAgo (number or null), recentCount, previousCount,
 * recentNetFlow, previousNetFlow, recentFailedCount }.
 */
function signalsFromFixture(json, now) {
    if (!Array.isArray(json)) {
        throw new SignalSourceError(SOURCE, "config", "The transaction signals fixture is malformed", undefined, [
            { index: null, field: "(file)", issue: "must be a list" },
        ]);
    }
    const items = json.map((entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const { lastTransactionDaysAgo: daysAgo, ...rest } = entry;
        const lastTransactionDate = typeof daysAgo === "number" ? new Date(now - daysAgo * DAY_MS).toISOString() : daysAgo;
        return { ...rest, lastTransactionDate };
    });
    try {
        return parseSignalsResponse({ items });
    } catch (err) {
        throw new SignalSourceError(SOURCE, "config", "The transaction signals fixture is malformed", undefined, err.details);
    }
}

function createStubSource({ env = process.env, readFile = (p) => fs.readFileSync(p, "utf8"), now = Date.now, logger = defaultLogger } = {}) {
    const file = fixturePath(env.TRANSACTION_SIGNALS_FIXTURE_PATH, DEFAULT_FIXTURE_PATH);
    let fixture;
    try {
        fixture = JSON.parse(readFile(file));
        signalsFromFixture(fixture, now()); // fail at start-up, not mid-run
    } catch (cause) {
        logger.error("Transaction signals fixture could not be read", { source: SOURCE, ...describeCause(cause), problems: cause.details });
        if (cause instanceof SignalSourceError) throw cause;
        throw new SignalSourceError(SOURCE, "config", "The transaction signals fixture could not be read", cause);
    }
    return async function getTransactionSignals(clients) {
        return pickRequested(checkClients(clients), signalsFromFixture(fixture, now()));
    };
}

/** getTransactionSignals() for SIGNALS_SOURCE. Tests pass their own env, callService and readFile. */
function createTransactionSignalsSource({ mode = process.env.SIGNALS_SOURCE, logger = defaultLogger, stub, api } = {}) {
    const selected = signalsMode(SOURCE, mode, logger);
    return selected === "stub" ? createStubSource({ logger, ...stub }) : createApiSource({ logger, ...api });
}

module.exports = { createTransactionSignalsSource, parseSignalsResponse, signalsFromFixture, WINDOW_DAYS, BATCH_SIZE };
