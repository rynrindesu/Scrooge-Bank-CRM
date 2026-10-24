"use strict";
/**
 * Churn model features (Feature 4, IDT-109). The ONE implementation: the offline training script
 * (scoring-service/model/build-dataset.js) and the scoring Lambda both call computeFeatures(), so
 * training and live scoring can never calculate a feature differently.
 *
 *   computeFeatures(transactions, activeAccountIds, complaintCount, asOfDate)
 *     -> { days_since_last_txn, txn_frequency_trend, net_flow_trend, failed_txn_rate,
 *          complaint_count_90d }
 *     -> null when the client has no active accounts (the score is then "Unscored")
 *
 * complaintCount is the client's complaint interactions in the same 90-day window, from
 * getComplaintCounts() (src/complaints). It is passed through as complaint_count_90d. FEATURES lists
 * what the current model uses; churn-lr-v1 does not use complaints yet, so scoring ignores the
 * value until a retrained model adds COMPLAINT_FEATURE to its features.
 *
 * The window is the 90 whole Singapore days before asOfDate (a "YYYY-MM-DD" Singapore date):
 * from 00:00 Singapore time 90 days earlier, up to but not including 00:00 on asOfDate. Anything
 * on or after asOfDate is ignored, so a score never sees the future. Day boundaries use the
 * Asia/Singapore time zone, matching the mock bank's daily files and ingestion (PR #16).
 *
 * Transactions are pooled across the client's active accounts only, as the spec requires; a
 * transaction on any other account is ignored. Each transaction needs accountId, transactionType
 * ("Deposit" | "Withdrawal"), amount (number or decimal string), date (ISO 8601 string or Date)
 * and status ("Completed" | "Pending" | "Failed"). Only Completed transactions count towards
 * activity and money flow; every status counts towards the failure rate.
 *
 * net_flow_trend is capped at +/-NET_FLOW_CAP: for a client with almost no deposits the "+1"
 * denominator is tiny, so one large withdrawal would otherwise give values in the thousands and
 * swamp the model. Beyond +/-3 times the usual monthly deposits, the size no longer matters.
 *
 * Plain JavaScript: no dependencies, no network, no database.
 */

const TIME_ZONE = "Asia/Singapore";
const WINDOW_DAYS = 90;
const RECENT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const NET_FLOW_CAP = 3;

// The features churn-lr-v1 uses, in model.json order. build-dataset.js writes these columns.
const FEATURES = Object.freeze([
    "days_since_last_txn",
    "txn_frequency_trend",
    "net_flow_trend",
    "failed_txn_rate",
]);
// Computed and passed through, but not in FEATURES until a model is trained with it.
const COMPLAINT_FEATURE = "complaint_count_90d";

const zoneParts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});

/** How far the time zone is ahead of UTC at this instant, in ms. */
function zoneOffsetMs(utcMs) {
    const p = Object.fromEntries(zoneParts.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    const asIfUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return asIfUtc - Math.floor(utcMs / 1000) * 1000;
}

const midnightCache = new Map();

/** UTC ms of 00:00 Singapore time on the Singapore date "YYYY-MM-DD" shifted by `addDays`. */
function sgtMidnight(isoDate, addDays = 0) {
    const key = `${isoDate}|${addDays}`;
    let ms = midnightCache.get(key);
    if (ms === undefined) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
        if (!m) throw new TypeError(`asOfDate must be a "YYYY-MM-DD" date, got ${JSON.stringify(isoDate)}`);
        const wall = Date.UTC(+m[1], +m[2] - 1, +m[3] + addDays); // midnight on the wall clock
        ms = wall - zoneOffsetMs(wall);
        const corrected = wall - zoneOffsetMs(ms); // in case the offset differs at the real instant
        if (corrected !== ms) ms = corrected;
        midnightCache.set(key, ms);
    }
    return ms;
}

function clamp(value, limit) {
    return Math.max(-limit, Math.min(limit, value));
}

function toMs(date) {
    const ms = date instanceof Date ? date.getTime() : Date.parse(date);
    if (Number.isNaN(ms)) throw new TypeError(`transaction date is not a valid timestamp: ${JSON.stringify(date)}`);
    return ms;
}

/**
 * @param {Array<object>} transactions  the client's transactions (any order; others are ignored)
 * @param {Iterable<string>} activeAccountIds  the client's accounts with accountStatus Active
 * @param {number} complaintCount  complaint interactions in the 90-day window (whole number >= 0)
 * @param {string} asOfDate  Singapore date "YYYY-MM-DD"; the window ends at its 00:00 Singapore time
 * @returns {{days_since_last_txn:number, txn_frequency_trend:number, net_flow_trend:number,
 *            failed_txn_rate:number, complaint_count_90d:number} | null}
 */
function computeFeatures(transactions, activeAccountIds, complaintCount, asOfDate) {
    if (!Number.isInteger(complaintCount) || complaintCount < 0) {
        throw new TypeError(`complaintCount must be a whole number, 0 or more, got ${JSON.stringify(complaintCount)}`);
    }
    const active = new Set([...(activeAccountIds || [])].map(String));
    if (active.size === 0) return null;

    const end = sgtMidnight(asOfDate);
    const recentStart = sgtMidnight(asOfDate, -RECENT_DAYS);
    const windowStart = sgtMidnight(asOfDate, -WINDOW_DAYS);

    let recentCount = 0;
    let priorCount = 0;
    let recentDeposits = 0;
    let recentWithdrawals = 0;
    let priorDeposits = 0;
    let all = 0;
    let failed = 0;
    let lastCompleted = -Infinity;

    for (const t of transactions || []) {
        if (!active.has(String(t.accountId))) continue;
        const ms = toMs(t.date);
        if (ms < windowStart || ms >= end) continue;

        all += 1;
        if (t.status === "Failed") failed += 1;
        if (t.status !== "Completed") continue;

        if (ms > lastCompleted) lastCompleted = ms;
        const amount = Number(t.amount);
        const isDeposit = t.transactionType === "Deposit";
        if (ms >= recentStart) {
            recentCount += 1;
            if (isDeposit) recentDeposits += amount;
            else recentWithdrawals += amount;
        } else {
            priorCount += 1;
            if (isDeposit) priorDeposits += amount;
        }
    }

    // "Average monthly" in the prior 60 days = that period's total / 2. The +1 keeps the ratio
    // defined (and small) for clients with no earlier activity.
    const priorMonths = (WINDOW_DAYS - RECENT_DAYS) / 30;
    return {
        days_since_last_txn:
            lastCompleted === -Infinity ? WINDOW_DAYS : Math.min((end - lastCompleted) / DAY_MS, WINDOW_DAYS),
        txn_frequency_trend: recentCount / (priorCount / priorMonths + 1),
        net_flow_trend: clamp((recentDeposits - recentWithdrawals) / (priorDeposits / priorMonths + 1), NET_FLOW_CAP),
        failed_txn_rate: all === 0 ? 0 : failed / all,
        [COMPLAINT_FEATURE]: complaintCount,
    };
}

module.exports = {
    computeFeatures,
    sgtMidnight,
    FEATURES,
    COMPLAINT_FEATURE,
    WINDOW_DAYS,
    RECENT_DAYS,
    NET_FLOW_CAP,
    TIME_ZONE,
};
