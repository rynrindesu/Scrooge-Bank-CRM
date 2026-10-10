
"use strict";

/**
 * Account lookup configuration: which client owns an account.
 *
 * The ingestion Lambda needs to find out which client owns each account.
 *
 * We support two ways of getting account information:
 * - stub: Read account data from a local JSON file.
 * - api:  Get account data from the Client Service.
 *
 * Both use the same function:
 *   lookupAccounts(accountIds)
 *
 * This means the ingestion logic works the same way in either mode.
 * We only need to change ACCOUNT_LOOKUP_MODE to switch sources.
 */

const { AccountLookupError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { createStubLookup } = require("./stub");
const { createApiLookup } = require("./api");

// The two supported account lookup modes.
const MODES = ["stub", "api"];

/**
 * Create the account lookup function based on the selected mode.
 *
 * The mode comes from ACCOUNT_LOOKUP_MODE unless provided directly.
 * Invalid or missing modes cause an error before ingestion starts.
 */
function createAccountLookup({
    mode = process.env.ACCOUNT_LOOKUP_MODE,
    logger = defaultLogger,
    stub,
    api,
} = {}) {

    // Clean up the mode value, e.g. " STUB " becomes "stub".
    const selected = typeof mode === "string" ? mode.trim().toLowerCase() : "";

    // Stop if the mode is missing or unsupported.
    if (!MODES.includes(selected)) {
        logger.error("ACCOUNT_LOOKUP_MODE is missing or not recognised", {
            setting: "ACCOUNT_LOOKUP_MODE",
            allowed: MODES,
            isSet: selected !== "",
        });

        throw new AccountLookupError(
            "config",
            `ACCOUNT_LOOKUP_MODE must be set to ${MODES.join(" or ")}`,
            undefined,
            [{ field: "ACCOUNT_LOOKUP_MODE", issue: selected === "" ? "is not set" : "is not a known mode" }],
        );
    }

    // Choose the lookup implementation based on the configured mode.
    const lookupAccounts =
        selected === "stub"
            ? createStubLookup({ logger, ...stub })
            : createApiLookup({ logger, ...api });

    logger.info("Account lookup ready", { mode: selected });

    // Return the selected function for the ingestion code to use.
    return lookupAccounts;
}

module.exports = { createAccountLookup, MODES };
