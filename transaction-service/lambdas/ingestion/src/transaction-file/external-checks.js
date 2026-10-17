"use strict";

/**
 * Check transactions using information outside the CSV file.
 *
 * Validation flow:
 * 1. validate.js first checks the CSV format, required fields,
 *    field values, and duplicate transaction IDs within the file.
 * 2. Only records that pass those checks are sent here.
 * 3. This file checks whether:
 *    - The transaction already exists in PostgreSQL.
 *    - The account exists.
 *    - The account belongs to the client stated in the CSV.
 * 4. Records that fail are moved from accepted to rejected,
 *    with their original CSV row number and rejection reasons.
 *
 * Account information comes from stub.js or api.js, depending
 * on ACCOUNT_LOOKUP_MODE. Existing transaction IDs come from
 * db/transactions.js.
 *
 * Both lookups are performed once per file. If either lookup fails,
 * the error is passed to the caller to handle.
 */

const REASON_ALREADY_EXISTS = "transactionId: already exists";
const REASON_UNKNOWN_ACCOUNT = "accountId: unknown account";
const REASON_OWNERSHIP_MISMATCH = "accountId: does not belong to the stated clientId";

/**
 * Apply database and account ownership checks.
 *
 * The lookup functions are provided by the caller.
 * This makes the function easier to test without real services.
 *
 * Returns the updated accepted/rejected lists and check statistics.
 */
async function applyExternalChecks({ accepted, rejected }, { lookupAccounts, findExistingIds }) {
    const stats = {
        accountIdsLookedUp: 0,
        alreadyExisting: 0,
        unknownAccounts: 0,
        ownershipMismatches: 0,
    };

    // Nothing to check if all records already failed CSV validation.
    if (accepted.length === 0) return { accepted, rejected, stats };

    // Collect IDs from the records that passed CSV validation.
    const accountIds = [...new Set(accepted.map((record) => record.accountId))];
    const transactionIds = accepted.map((record) => record.transactionId);

    stats.accountIdsLookedUp = accountIds.length;

    // Retrieve account information and existing transaction IDs together.
    const [accounts, existingIds] = await Promise.all([
        lookupAccounts(accountIds),
        findExistingIds(transactionIds),
    ]);

    // The account lookup must return an object.
    if (accounts === null || typeof accounts !== "object") {
        throw new TypeError("lookupAccounts must return an object keyed by accountId");
    }

    // Store IDs in lowercase for consistent comparisons.
    const accountById = new Map(
        Object.entries(accounts).map(([id, value]) => [id.toLowerCase(), value])
    );

    const existing = new Set(
        [...existingIds].map((id) => String(id).toLowerCase())
    );

    const stillAccepted = [];
    const newlyRejected = [];

    // Check each transaction that passed the CSV rules.
    for (const record of accepted) {
        const reasons = [];

        // Reject transactions already stored in PostgreSQL.
        if (existing.has(record.transactionId)) {
            reasons.push(REASON_ALREADY_EXISTS);
            stats.alreadyExisting += 1;
        }

        const account = accountById.get(record.accountId);

        // Reject accounts that do not exist.
        if (!account) {
            reasons.push(REASON_UNKNOWN_ACCOUNT);
            stats.unknownAccounts += 1;

        // Reject accounts belonging to a different client.
        } else if (account.clientId !== record.clientId) {
            reasons.push(REASON_OWNERSHIP_MISMATCH);
            stats.ownershipMismatches += 1;
        }

        // Account status is not used for rejection.

        if (reasons.length === 0) {
            // All external checks passed.
            stillAccepted.push(record);
        } else {
            // Move the transaction to the rejected list.
            newlyRejected.push({
                row: record.rowNumber,
                transactionId: record.transactionId,
                accountId: record.accountId,
                reasons,
            });
        }
    }

    return {
        accepted: stillAccepted,

        // Combine CSV rejections with external-check rejections.
        rejected: [...rejected, ...newlyRejected].sort((a, b) => a.row - b.row),

        stats,
    };
}

module.exports = {
    applyExternalChecks,
    REASON_ALREADY_EXISTS,
    REASON_UNKNOWN_ACCOUNT,
    REASON_OWNERSHIP_MISMATCH,
};
