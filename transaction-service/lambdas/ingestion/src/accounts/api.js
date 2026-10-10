
"use strict";

/**
 * API account lookup.
 *
 * This is used when ACCOUNT_LOOKUP_MODE=api.
 * Instead of reading accounts.json, we ask Client Service for account information.
 *
 * Request:
 *   POST /api/accounts/lookup
 *   Body: { accountIds: [...] }
 *
 * The response format is not confirmed yet.
 * If Client Service uses a different format, update parseLookupResponse().
 *
 * This file only retrieves account information.
 * The actual transaction ownership checks happen in external-checks.js.
 */

const { callService: sharedCallService } = require("@crm/shared/http-client");
const { AccountLookupError } = require("../errors");
const { logger: defaultLogger } = require("../logger");

// Check that account and client IDs have a valid UUID format.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Limit how many problems are reported.
const MAX_REPORTED_PROBLEMS = 20;

// Settings needed to call Client Service using service authentication.
const REQUIRED_SETTINGS = ["CLIENT_SERVICE_URL", "COGNITO_TOKEN_URL", "SERVICE_CLIENT_SECRET_ARN"];

/**
 * Check and organise the response from Client Service.
 *
 * Currently expects:
 *   { accounts: [{ accountId, clientId, accountStatus }] }
 *
 * Returns a Map:
 *   accountId -> { clientId, accountStatus }
 *
 * Unknown accounts are expected to be omitted from the response.
 */
function parseLookupResponse(body) {
    const problems = [];

    // Collect response problems without logging account or client IDs.
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
    };

    // Stop if the response has an unexpected structure.
    const fail = () => {
        throw new AccountLookupError(
            "invalid_response",
            "The account lookup response was not in the expected format",
            undefined,
            problems,
        );
    };

    // The response must contain an accounts array.
    if (body === null || typeof body !== "object" || !Array.isArray(body.accounts)) {
        report(null, "accounts", "must be a list in the response body");
        fail();
    }

    const accounts = new Map();

    body.accounts.forEach((entry, index) => {
        // Each account must be an object.
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
            report(index, "(entry)", "must be an object");
            return;
        }

        // Validate the account and client IDs.
        const idIsValid = typeof entry.accountId === "string" && UUID.test(entry.accountId);
        const clientIsValid = typeof entry.clientId === "string" && UUID.test(entry.clientId);

        if (!idIsValid) report(index, "accountId", "must be a valid UUID");
        if (!clientIsValid) report(index, "clientId", "must be a valid UUID");

        // Account status is returned but not used to reject transactions.
        const status = entry.accountStatus;
        const statusIsValid = status === undefined || status === null || typeof status === "string";

        if (!statusIsValid) report(index, "accountStatus", "must be text");

        // Skip invalid entries.
        if (!idIsValid || !clientIsValid || !statusIsValid) return;

        // Use lowercase IDs for consistent comparisons.
        const accountId = entry.accountId.toLowerCase();

        // The same account should not appear twice in the response.
        if (accounts.has(accountId)) {
            report(index, "accountId", "appears more than once");
            return;
        }

        // Store the account's owner and status.
        accounts.set(accountId, {
            clientId: entry.clientId.toLowerCase(),
            accountStatus: typeof status === "string" ? status : null,
        });
    });

    // Reject the response if any entries were invalid.
    if (problems.length > 0) fail();

    return accounts;
}

/**
 * Get safe error information for logging.
 *
 * Only log the error name and code.
 * Do not log messages or details because Client Service
 * might include sensitive account information in them.
 */
function describeCause(cause) {
    return {
        causeName: cause && cause.name,
        causeCode: cause && cause.code,
    };
}

/**
 * Create a function that retrieves accounts from Client Service.
 *
 * Check configuration immediately so missing settings are caught
 * before the Lambda starts processing SFTP files.
 *
 * Tests can provide their own environment settings and callService function.
 */
function createApiLookup({ env = process.env, callService = sharedCallService, logger = defaultLogger } = {}) {

    // Find any missing configuration settings.
    const missing = REQUIRED_SETTINGS.filter((name) => String(env[name] || "").trim() === "");

    if (missing.length > 0) {
        logger.error("Account lookup API is not configured", { missingSettings: missing });

        throw new AccountLookupError(
            "config",
            "The account lookup service is not configured",
            undefined,
            missing.map((name) => ({ field: name, issue: "is not set" })),
        );
    }

    // Remove trailing slashes so the endpoint URL is formed correctly.
    const baseUrl = env.CLIENT_SERVICE_URL.trim().replace(/\/+$/, "");

    // Check that the Client Service URL is valid.
    try {
        new URL(baseUrl); // eslint-disable-line no-new
    } catch (cause) {
        logger.error("Account lookup API is not configured", { invalidSetting: "CLIENT_SERVICE_URL" });

        throw new AccountLookupError("config", "The account lookup service URL is not valid", cause, [
            { field: "CLIENT_SERVICE_URL", issue: "must be a URL" },
        ]);
    }

    // Return the function that ingestion will call to retrieve accounts.
    return async function lookupAccounts(accountIds) {

        // Remove duplicate IDs and convert them to lowercase.
        const requested = [...new Set(accountIds.map((id) => String(id).toLowerCase()))];

        // No accounts to look up, so no API request is needed.
        if (requested.length === 0) return {};

        let response;

        try {
            // Ask Client Service for all requested accounts in one API call.
            response = await callService(`${baseUrl}/api/accounts/lookup`, {
                method: "POST",
                body: { accountIds: requested },
            });
        } catch (cause) {
            logger.error("Account lookup request failed", {
                mode: "api",
                kind: "unavailable",
                accountIdCount: requested.length, // how many accounts were asked about, never which
                ...describeCause(cause),
            });

            throw new AccountLookupError("unavailable", "The account lookup request failed", cause);
        }

        let known;

        try {
            // Validate and organise the response from Client Service.
            known = parseLookupResponse(response && response.data);
        } catch (err) {
            if (err instanceof AccountLookupError) {
                logger.error("Account lookup response was not in the expected format", {
                    mode: "api",
                    kind: err.kind,
                    problems: err.details,
                });
            }
            throw err;
        }

        // Return only accounts that were requested.
        const found = {};

        for (const accountId of requested) {
            const account = known.get(accountId);
            if (account) found[accountId] = { ...account };
        }

        return found;
    };
}

module.exports = { createApiLookup, parseLookupResponse, REQUIRED_SETTINGS };
