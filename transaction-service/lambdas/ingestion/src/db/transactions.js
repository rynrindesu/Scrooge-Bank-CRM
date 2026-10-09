"use strict";

/**
 * Check whether transactions already exist in the database.
 *
 * This file only reads from the Transaction table.
 * It does not insert or update transactions.
 *
 * Database access is handled by @crm/shared.
 */

const { query: sharedQuery } = require("@crm/shared/db");

/**
 * Find which transaction IDs already exist in the database.
 *
 * All IDs are checked in one database query.
 *
 * Returns a Set containing the existing transaction IDs.
 * Tests can provide a different query function.
 */
async function findExistingTransactionIds(transactionIds, { query = sharedQuery } = {}) {

    // Convert IDs to lowercase and remove duplicates.
    const ids = [...new Set(transactionIds.map((id) => String(id).toLowerCase()))];

    // Skip the database query if there are no IDs to check.
    if (ids.length === 0) return new Set();

    // Find all matching transaction IDs in one query.
    const { rows } = await query(
        "SELECT transaction_id FROM transaction WHERE transaction_id = ANY($1::uuid[])",
        [ids],
    );

    // Return the existing IDs as a Set for easy duplicate checking.
    return new Set(rows.map((row) => String(row.transaction_id).toLowerCase()));
}

module.exports = { findExistingTransactionIds };
