"use strict";

/**
 * Churn signals for one page of clients (IDT-73).
 *
 *   gatherPage({ page, pageSize, clientId?, asOf }, sources)
 *     -> { totalItems, clients: [{ clientId, assignedAgentId, accountIds, basedOnAccountCount,
 *                                 signal, complaintCount, features }] }
 *
 * 1. client-service: the page of clients, each with its active accounts and assigned agent.
 * 2. For clients with at least one active account, in parallel:
 *    transaction-service signals pooled across those accounts, and interaction-service
 *    complaint counts for the last 90 days.
 * 3. featuresFromSignals() for each of them.
 *
 * A client with no active accounts gets signal, complaintCount and features null, and is scored
 * Unscored; the other services are not asked about it. So is a client in the new-account grace
 * period (derive.js): no transactions ever and an oldest account under 30 days old. Nothing was
 * pooled for that client, so its basedOnAccountCount is 0. Scoring never reads another schema:
 * everything comes from these three APIs.
 *
 * sources: { getActiveAccounts, getTransactionSignals, getComplaintCounts }; createSources()
 * builds them from SIGNALS_SOURCE and COMPLAINT_SOURCE.
 */

const { createAccountsSource } = require("./accounts");
const { createTransactionSignalsSource } = require("./transactions");
const { featuresFromSignals, inNewAccountGrace, NEW_ACCOUNT_REASON } = require("./derive");
const { createComplaintSource } = require("../complaints");
const { TIME_ZONE } = require("../model/features");

/** The Singapore calendar date ("YYYY-MM-DD") of an instant; complaint windows use it. */
function singaporeDate(ms) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

async function gatherPage({ page, pageSize, clientId, asOf }, { getActiveAccounts, getTransactionSignals, getComplaintCounts }) {
    const asOfMs = Date.parse(asOf);
    if (!Number.isFinite(asOfMs)) throw new TypeError("asOf must be an ISO timestamp");

    const { items, totalItems } = await getActiveAccounts({ page, pageSize, clientId });
    const scorable = items.filter((c) => c.accountIds.length > 0);

    let signals = new Map();
    let complaints = {};
    if (scorable.length > 0) {
        [signals, complaints] = await Promise.all([
            getTransactionSignals(scorable.map(({ clientId: id, accountIds }) => ({ clientId: id, accountIds }))),
            // The 90 days before 00:00 Singapore time on the run's date, as features.js counts.
            getComplaintCounts(scorable.map((c) => c.clientId), { asOfDate: singaporeDate(asOfMs) }),
        ]);
    }

    const clients = items.map((c) => {
        const base = { clientId: c.clientId, assignedAgentId: c.assignedAgentId, accountIds: c.accountIds, basedOnAccountCount: c.accountIds.length };
        if (c.accountIds.length === 0) return { ...base, signal: null, complaintCount: null, features: null };
        const signal = signals.get(c.clientId);
        const complaintCount = complaints[c.clientId] ?? 0;
        const openedAt = c.oldestAccountOpenedAt ?? null;
        if (inNewAccountGrace(signal, openedAt, asOfMs)) {
            return { ...base, basedOnAccountCount: 0, signal, complaintCount, features: null, unscoredReason: NEW_ACCOUNT_REASON };
        }
        return { ...base, signal, complaintCount, features: featuresFromSignals(signal, complaintCount, asOfMs, openedAt) };
    });
    return { totalItems, clients };
}

/** The three sources from the environment. A misconfigured source fails here, at start-up. */
function createSources(options = {}) {
    return {
        getActiveAccounts: createAccountsSource(options.accounts),
        getTransactionSignals: createTransactionSignalsSource(options.transactions),
        getComplaintCounts: createComplaintSource(options.complaints),
    };
}

module.exports = { gatherPage, createSources, singaporeDate };
