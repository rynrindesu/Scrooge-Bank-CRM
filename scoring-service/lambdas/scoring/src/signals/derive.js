"use strict";

/**
 * Turns one client's pooled transaction signals into the churn model's features (IDT-73).
 *
 *   featuresFromSignals(signal, complaintCount, asOf, oldestAccountOpenedAt?)
 *     -> { days_since_last_txn, txn_frequency_trend, net_flow_trend, failed_txn_rate,
 *          complaint_count_90d }
 *
 * The same feature names as computeFeatures() in src/model/features.js, so scoreClient() takes
 * either. The signals are aggregates from transaction-service ("recent" = the last WINDOW_DAYS,
 * "previous" = the WINDOW_DAYS before), so scoring never sees a raw transaction:
 *
 *   days since last transaction  asOf - lastTransactionDate, in days, capped at 90. With no
 *                                transaction ever: since the oldest account opened, or 90 if unknown
 *   frequency trend              recentCount / (previousCount + 1)
 *   balance trend                recentNetFlow / (|previousNetFlow| + 1), capped at +/-3
 *   failure rate                 recentFailedCount / recentCount (0 if no recent transactions)
 *
 * The +1s keep each ratio defined and small for clients with no earlier activity, as in
 * features.js. Frequency and balance trends compare the last 30 days with a 30-day baseline,
 * like the model's "average monthly" baseline.
 *
 * Known gap: churn-lr-v1 was trained with balance trend over prior *deposits* and failure rate
 * over 90 days (features.js). The signals contract has neither, so those two features are close
 * stand-ins, not the trained definitions. If transaction-service adds previousDeposits and 90-day
 * counts, change only this function.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 90; // the model's window: anything older is "no recent transactions"
const NET_FLOW_CAP = 3;
// A client who has never transacted is not churning while their oldest account is this new, so every account is.
const NEW_ACCOUNT_GRACE_DAYS = 30;
const NEW_ACCOUNT_REASON = "new account with no transactions yet";

function clamp(value, limit) {
    return Math.max(-limit, Math.min(limit, value));
}

/**
 * @param {{ lastTransactionDate: string|null, recentCount: number, previousCount: number,
 *           recentNetFlow: number, previousNetFlow: number, recentFailedCount: number }} signal
 * @param {number} complaintCount  complaint interactions in the last 90 days
 * @param {number|Date|string} asOf  when the run started; days are counted back from here
 * @param {string|null} [oldestAccountOpenedAt]  used only when the client has never transacted
 */
function featuresFromSignals(signal, complaintCount, asOf, oldestAccountOpenedAt = null) {
    if (!Number.isInteger(complaintCount) || complaintCount < 0) {
        throw new TypeError(`complaintCount must be a whole number, 0 or more, got ${JSON.stringify(complaintCount)}`);
    }
    const asOfMs = asOf instanceof Date ? asOf.getTime() : typeof asOf === "number" ? asOf : Date.parse(asOf);
    if (!Number.isFinite(asOfMs)) throw new TypeError("asOf must be a valid time");

    const since = signal.lastTransactionDate ?? oldestAccountOpenedAt;
    const last = since === null ? null : Date.parse(since);
    const days = last === null ? MAX_DAYS : Math.min(Math.max((asOfMs - last) / DAY_MS, 0), MAX_DAYS);

    return {
        days_since_last_txn: days,
        txn_frequency_trend: signal.recentCount / (signal.previousCount + 1),
        net_flow_trend: clamp(signal.recentNetFlow / (Math.abs(signal.previousNetFlow) + 1), NET_FLOW_CAP),
        // Capped at 1 in case recentCount counts Completed transactions only.
        failed_txn_rate: signal.recentCount === 0 ? 0 : Math.min(signal.recentFailedCount / signal.recentCount, 1),
        complaint_count_90d: complaintCount,
    };
}

/**
 * True while a client has never transacted and their oldest active account is under
 * NEW_ACCOUNT_GRACE_DAYS old. No opening date means no grace period.
 */
function inNewAccountGrace(signal, oldestAccountOpenedAt, asOfMs) {
    if (signal.lastTransactionDate !== null || !oldestAccountOpenedAt) return false;
    return asOfMs - Date.parse(oldestAccountOpenedAt) < NEW_ACCOUNT_GRACE_DAYS * DAY_MS;
}

module.exports = { featuresFromSignals, inNewAccountGrace, MAX_DAYS, NET_FLOW_CAP, NEW_ACCOUNT_GRACE_DAYS, NEW_ACCOUNT_REASON };
