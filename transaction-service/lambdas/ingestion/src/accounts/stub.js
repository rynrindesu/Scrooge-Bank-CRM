"use strict";

/**
 * Stub account lookup.
 *
 * Until Client Service is ready, we read account information from a JSON file.
 * This lets us check whether an account exists and which client owns it.
 *
 * The file path comes from ACCOUNTS_FIXTURE_PATH, or defaults to
 * mock-core-banking shared accounts.json once it is available.
 *
 * The final JSON structure is not confirmed yet.
 * Only parseAccountsFixture() needs to change if its layout changes.
 */

const fs = require("node:fs");
const path = require("node:path");
const { AccountLookupError } = require("../errors");
const { logger: defaultLogger } = require("../logger");

// Pattern used to check whether an ID has the correct UUID format.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Limit the number of fixture errors included in an error report.
const MAX_REPORTED_PROBLEMS = 20;

// Default location of mock-core-banking's shared account fixture.
const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "../../../../../mock-core-banking/fixtures/accounts.json");

/**
 * Check the JSON fixture and organise accounts for quick lookup.
 *
 * Currently assumes the file contains an array of account objects.
 * Only accountId, clientId and accountStatus are used.
 *
 * Returns a Map:
 *   accountId -> { clientId, accountStatus }
 */
function parseAccountsFixture(json) {
    const problems = [];

    // Record a problem without including sensitive account details.
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
    };

    // Stop processing if the fixture contains invalid data.
    const fail = () => {
        throw new AccountLookupError("config", "The accounts fixture is malformed", undefined, problems);
    };

    // The current expected format is a list of accounts.
    if (!Array.isArray(json)) {
        report(null, "(file)", "must be a list of accounts");
        fail();
    }

    const accounts = new Map();

    json.forEach((entry, index) => {
        // Each account must be a JSON object.
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
            report(index, "(entry)", "must be an object");
            return;
        }

        // Check that both IDs have the correct UUID format.
        const idIsValid = typeof entry.accountId === "string" && UUID.test(entry.accountId);
        const clientIsValid = typeof entry.clientId === "string" && UUID.test(entry.clientId);

        if (!idIsValid) report(index, "accountId", "must be a valid UUID");
        if (!clientIsValid) report(index, "clientId", "must be a valid UUID");

        // Account status is returned but not used for rejection.
        const status = entry.accountStatus;
        const statusIsValid = status === undefined || status === null || typeof status === "string";

        if (!statusIsValid) report(index, "accountStatus", "must be text");

        // Skip this entry if any required data is invalid.
        if (!idIsValid || !clientIsValid || !statusIsValid) return;

        // Use lowercase IDs so comparisons are case-insensitive.
        const accountId = entry.accountId.toLowerCase();

        // Each account ID should appear only once.
        if (accounts.has(accountId)) {
            report(index, "accountId", "appears more than once");
            return;
        }

        // Store the account's owner and status for later lookup.
        accounts.set(accountId, {
            clientId: entry.clientId.toLowerCase(),
            accountStatus: typeof status === "string" ? status : null,
        });
    });

    // Reject the entire fixture if any entries were invalid.
    if (problems.length > 0) fail();

    return accounts;
}

/**
 * Read the accounts JSON file and convert it into a Map.
 * Report clear errors if the file is missing or contains invalid data.
 */
function loadFixture(fixturePath, readFile, logger) {
    let text;

    try {
        text = readFile(fixturePath, "utf8");
    } catch (cause) {
        logger.error("Accounts fixture could not be read", {
            fixturePath,
            causeCode: cause && cause.code,
        });
        throw new AccountLookupError("config", "The accounts fixture could not be read", cause);
    }

    let json;

    try {
        json = JSON.parse(text);
    } catch (cause) {
        logger.error("Accounts fixture is not valid JSON", { fixturePath });
        throw new AccountLookupError("config", "The accounts fixture is not valid JSON", cause);
    }

    try {
        return parseAccountsFixture(json);
    } catch (err) {
        if (err instanceof AccountLookupError) {
            logger.error("Accounts fixture is malformed", {
                fixturePath,
                problems: err.details,
            });
        }
        throw err;
    }
}

/**
 * Create a lookup function using the accounts in the JSON fixture.
 *
 * The file is loaded once when this function is created.
 * Unknown account IDs are not included in the result.
 */
function createStubLookup({
    fixturePath = process.env.ACCOUNTS_FIXTURE_PATH || DEFAULT_FIXTURE_PATH,
    readFile = fs.readFileSync,
    logger = defaultLogger,
} = {}) {

    // Load and validate the account fixture before ingestion begins.
    const accounts = loadFixture(path.resolve(fixturePath), readFile, logger);

    // Return the function that ingestion will call to check accounts.
    return async function lookupAccounts(accountIds) {
        const found = {};

        for (const accountId of accountIds) {
            const key = String(accountId).toLowerCase();
            const account = accounts.get(key);

            // Only include accounts that exist in the fixture.
            if (account) found[key] = { ...account };
        }

        return found;
    };
}

module.exports = { createStubLookup, parseAccountsFixture, DEFAULT_FIXTURE_PATH };
