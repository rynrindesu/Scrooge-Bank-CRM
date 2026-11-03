"use strict";

/**
 * Active accounts per client (IDT-73), one page at a time.
 *
 *   getActiveAccounts({ page, pageSize, clientId? })
 *     -> { items: [{ clientId, assignedAgentId, accountIds, oldestAccountOpenedAt? }], page, pageSize, totalItems }
 *
 * accountIds: [] means the client has no active accounts, so it is scored Unscored.
 * oldestAccountOpenedAt: when the oldest active account opened. The stub has no opening dates, and
 * a client-service without this field is still accepted: such a client just gets no grace period.
 *
 * - api:  GET {CLIENT_SERVICE_URL}/api/clients/active-accounts?page=&pageSize=&clientId=
 *         (client-service, scoring service token only; contract in AGENTS.md).
 * - stub: the mock bank's fixtures/accounts.json (ACCOUNTS_FIXTURE_PATH), grouped by client.
 *         Only Active accounts count. Every client is assigned STUB_ASSIGNED_AGENT_ID.
 *
 * Client and account IDs are returned in lowercase.
 */

const fs = require("node:fs");
const path = require("node:path");
const { callService: sharedCallService } = require("@crm/shared/http-client");
const { SignalSourceError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { UUID, signalsMode, serviceBaseUrl, fixturePath, describeCause } = require("./config");

const SOURCE = "accounts";
const MAX_PAGE_SIZE = 100; // the endpoint's limit, and one SQS page of scoring
const MAX_REPORTED_PROBLEMS = 20;
const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "../../../../../mock-core-banking/fixtures/accounts.json");
const DEFAULT_STUB_AGENT_ID = "00000000-0000-4000-8000-00000000a9e7"; // synthetic, matches no real user

function checkPageRequest({ page, pageSize, clientId } = {}) {
    const problems = [];
    if (!Number.isInteger(page) || page < 1) problems.push({ field: "page", issue: "must be a whole number, 1 or more" });
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)
        problems.push({ field: "pageSize", issue: `must be between 1 and ${MAX_PAGE_SIZE}` });
    if (clientId !== undefined && clientId !== null && !(typeof clientId === "string" && UUID.test(clientId)))
        problems.push({ field: "clientId", issue: "must be a UUID" });
    if (problems.length > 0) throw new SignalSourceError(SOURCE, "invalid_request", "The active accounts request is not valid", undefined, problems);
    return { page, pageSize, clientId: clientId ? clientId.toLowerCase() : null };
}

/** Checks one page from client-service. Throws invalid_response listing the problems. */
function parseActiveAccountsPage(body) {
    const problems = [];
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
    };
    const fail = () => {
        throw new SignalSourceError(SOURCE, "invalid_response", "The active accounts response was not in the expected format", undefined, problems);
    };
    if (body === null || typeof body !== "object" || !Array.isArray(body.items)) {
        report(null, "items", "must be a list in the response body");
        fail();
    }
    if (!Number.isInteger(body.totalItems) || body.totalItems < 0) report(null, "totalItems", "must be a whole number, 0 or more");

    const seen = new Set();
    const items = [];
    body.items.forEach((entry, index) => {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return report(index, "(entry)", "must be an object");
        const { clientId, assignedAgentId, accountIds, oldestAccountOpenedAt } = entry;
        if (!(typeof clientId === "string" && UUID.test(clientId))) return report(index, "clientId", "must be a valid UUID");
        if (!(typeof assignedAgentId === "string" && assignedAgentId.trim() !== ""))
            return report(index, "assignedAgentId", "must be a non-empty string");
        if (!Array.isArray(accountIds) || accountIds.some((id) => !(typeof id === "string" && UUID.test(id))))
            return report(index, "accountIds", "must be a list of UUIDs");
        const hasOpenedAt = oldestAccountOpenedAt !== undefined && oldestAccountOpenedAt !== null;
        if (hasOpenedAt && !(typeof oldestAccountOpenedAt === "string" && Number.isFinite(Date.parse(oldestAccountOpenedAt))))
            return report(index, "oldestAccountOpenedAt", "must be a timestamp or null");
        const id = clientId.toLowerCase();
        if (seen.has(id)) return report(index, "clientId", "appears more than once");
        seen.add(id);
        items.push({
            clientId: id,
            assignedAgentId,
            accountIds: [...new Set(accountIds.map((a) => a.toLowerCase()))],
            ...(hasOpenedAt ? { oldestAccountOpenedAt } : {}),
        });
    });
    if (problems.length > 0) fail();
    return { items, totalItems: body.totalItems };
}

function createApiSource({ env = process.env, callService = sharedCallService, logger = defaultLogger } = {}) {
    const baseUrl = serviceBaseUrl(SOURCE, env, "CLIENT_SERVICE_URL", logger);
    return async function getActiveAccounts(request) {
        const { page, pageSize, clientId } = checkPageRequest(request);
        const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        if (clientId) query.set("clientId", clientId);
        let response;
        try {
            response = await callService(`${baseUrl}/api/clients/active-accounts?${query}`, { method: "GET" });
        } catch (cause) {
            logger.error("Active accounts request failed", { source: SOURCE, kind: "unavailable", page, ...describeCause(cause) });
            throw new SignalSourceError(SOURCE, "unavailable", "The active accounts request failed", cause);
        }
        try {
            return { ...parseActiveAccountsPage(response && response.data), page, pageSize };
        } catch (err) {
            logger.error("Active accounts response was not in the expected format", { source: SOURCE, kind: err.kind, problems: err.details });
            throw err;
        }
    };
}

/** Groups the mock bank's accounts by client, sorted by clientId so paging is stable. */
function clientsFromFixture(accounts, assignedAgentId) {
    if (!Array.isArray(accounts)) {
        throw new SignalSourceError(SOURCE, "config", "The accounts fixture is malformed", undefined, [
            { index: null, field: "(file)", issue: "must be a list of accounts" },
        ]);
    }
    const byClient = new Map();
    accounts.forEach((account, index) => {
        const ok = account && typeof account.clientId === "string" && UUID.test(account.clientId)
            && typeof account.accountId === "string" && UUID.test(account.accountId);
        if (!ok) {
            throw new SignalSourceError(SOURCE, "config", "The accounts fixture is malformed", undefined, [
                { index, field: "clientId/accountId", issue: "must be UUIDs" },
            ]);
        }
        const clientId = account.clientId.toLowerCase();
        if (!byClient.has(clientId)) byClient.set(clientId, []);
        if (account.accountStatus === "Active") byClient.get(clientId).push(account.accountId.toLowerCase());
    });
    return [...byClient.keys()].sort().map((clientId) => ({ clientId, assignedAgentId, accountIds: byClient.get(clientId) }));
}

function createStubSource({ env = process.env, readFile = (p) => fs.readFileSync(p, "utf8"), logger = defaultLogger } = {}) {
    const file = fixturePath(env.ACCOUNTS_FIXTURE_PATH, DEFAULT_FIXTURE_PATH);
    let clients;
    try {
        clients = clientsFromFixture(JSON.parse(readFile(file)), (env.STUB_ASSIGNED_AGENT_ID || DEFAULT_STUB_AGENT_ID).trim());
    } catch (cause) {
        logger.error("Accounts fixture could not be read", { source: SOURCE, ...describeCause(cause), problems: cause.details });
        if (cause instanceof SignalSourceError) throw cause;
        throw new SignalSourceError(SOURCE, "config", "The accounts fixture could not be read", cause);
    }
    return async function getActiveAccounts(request) {
        const { page, pageSize, clientId } = checkPageRequest(request);
        const matching = clientId ? clients.filter((c) => c.clientId === clientId) : clients;
        const items = matching.slice((page - 1) * pageSize, page * pageSize).map((c) => ({ ...c, accountIds: [...c.accountIds] }));
        return { items, page, pageSize, totalItems: matching.length };
    };
}

/** getActiveAccounts() for SIGNALS_SOURCE. Tests pass their own env, callService and readFile. */
function createAccountsSource({ mode = process.env.SIGNALS_SOURCE, logger = defaultLogger, stub, api } = {}) {
    const selected = signalsMode(SOURCE, mode, logger);
    return selected === "stub" ? createStubSource({ logger, ...stub }) : createApiSource({ logger, ...api });
}

module.exports = { createAccountsSource, parseActiveAccountsPage, clientsFromFixture, MAX_PAGE_SIZE, DEFAULT_STUB_AGENT_ID };
