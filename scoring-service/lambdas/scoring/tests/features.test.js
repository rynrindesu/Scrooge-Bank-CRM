"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeFeatures, sgtMidnight, NET_FLOW_CAP } = require("../src/model/features");

const A = "acct-a";
const B = "acct-b";
const AS_OF = "2026-10-15"; // window: 2026-07-17 00:00 SGT (2026-07-16T16:00Z) up to 2026-10-15 00:00 SGT (2026-10-14T16:00Z)

function txn(date, { type = "Withdrawal", amount = "10.00", status = "Completed", account = A } = {}) {
    return { accountId: account, transactionType: type, amount, date, status };
}

/** n transactions spread over [fromDaysBefore, toDaysBefore) days before AS_OF, at 12:00 SGT. */
function spread(n, fromDaysBefore, toDaysBefore, opts) {
    const out = [];
    for (let i = 0; i < n; i += 1) {
        const daysBefore = fromDaysBefore - ((fromDaysBefore - toDaysBefore) * i) / n;
        const ms = sgtMidnight(AS_OF, -Math.ceil(daysBefore)) + 12 * 3600 * 1000;
        out.push(txn(new Date(ms).toISOString(), opts));
    }
    return out;
}

test("no active accounts gives null (the client is Unscored)", () => {
    assert.equal(computeFeatures([txn("2026-10-10T00:00:00Z")], [], AS_OF), null);
    assert.equal(computeFeatures([], new Set(), AS_OF), null);
});

test("a client with active accounts but no transactions gets well-defined features", () => {
    assert.deepEqual(computeFeatures([], [A], AS_OF), {
        days_since_last_txn: 90,
        txn_frequency_trend: 0,
        net_flow_trend: 0,
        failed_txn_rate: 0,
    });
});

test("Singapore midnight is 16:00 UTC the day before", () => {
    assert.equal(new Date(sgtMidnight("2026-10-15")).toISOString(), "2026-10-14T16:00:00.000Z");
    assert.equal(new Date(sgtMidnight("2026-10-15", -90)).toISOString(), "2026-07-16T16:00:00.000Z");
});

test("the window is the 90 Singapore days before asOfDate: the future and the distant past are ignored", () => {
    const inside = [txn("2026-10-14T15:59:59Z"), txn("2026-07-16T16:00:00Z")];
    const outside = [
        txn("2026-10-14T16:00:00Z"), // 00:00 SGT on asOfDate itself: not yet "the past"
        txn("2026-12-01T00:00:00Z"), // the future
        txn("2026-07-16T15:59:59Z"), // one second before the window
    ];
    const f = computeFeatures([...inside, ...outside], [A], AS_OF);
    const g = computeFeatures(inside, [A], AS_OF);
    assert.deepEqual(f, g);
    assert.ok(Math.abs(f.days_since_last_txn - 1 / 86400) < 1e-9, "last transaction 1 second before the window end");
});

test("adding later transactions never changes a past snapshot (no future leakage)", () => {
    const history = spread(120, 90, 0);
    const later = spread(50, 0, -40); // after asOfDate
    assert.deepEqual(computeFeatures([...history, ...later], [A], AS_OF), computeFeatures(history, [A], AS_OF));
});

test("only the client's active accounts are pooled", () => {
    const onA = spread(30, 30, 0);
    const onB = spread(30, 30, 0, { account: B });
    assert.deepEqual(computeFeatures([...onA, ...onB], [A], AS_OF), computeFeatures(onA, [A], AS_OF));
    const both = computeFeatures([...onA, ...onB], [A, B], AS_OF);
    assert.ok(both.txn_frequency_trend > computeFeatures(onA, [A], AS_OF).txn_frequency_trend);
});

test("txn_frequency_trend = last-30-day count / (average monthly count in the prior 60 days + 1)", () => {
    const recent = spread(20, 30, 0);
    const prior = spread(80, 90, 30); // 40 a month
    const f = computeFeatures([...recent, ...prior], [A], AS_OF);
    assert.equal(f.txn_frequency_trend, 20 / (40 + 1));
});

test("only Completed transactions count towards frequency, flow and recency; every status counts towards failures", () => {
    const completed = spread(10, 30, 0);
    const failed = spread(5, 20, 1, { status: "Failed" });
    const pending = spread(5, 20, 1, { status: "Pending" });
    const f = computeFeatures([...completed, ...failed, ...pending], [A], AS_OF);
    const g = computeFeatures(completed, [A], AS_OF);
    assert.equal(f.txn_frequency_trend, g.txn_frequency_trend);
    assert.equal(f.net_flow_trend, g.net_flow_trend);
    assert.equal(f.days_since_last_txn, g.days_since_last_txn);
    assert.equal(f.failed_txn_rate, 5 / 20);
    assert.equal(g.failed_txn_rate, 0);
});

test("net_flow_trend = (deposits - withdrawals) in the last 30 days / (average monthly deposits before + 1)", () => {
    const txns = [
        ...spread(2, 90, 30, { type: "Deposit", amount: "3000.00" }), // 6000 over 2 months = 3000 a month
        ...spread(1, 20, 10, { type: "Deposit", amount: "3000.00" }),
        ...spread(4, 25, 1, { amount: "250.00" }),
    ];
    const f = computeFeatures(txns, [A], AS_OF);
    assert.equal(f.net_flow_trend, (3000 - 1000) / (3000 + 1));
});

test("net_flow_trend is capped at +/-3 so one big withdrawal can't swamp the score", () => {
    const f = computeFeatures(spread(1, 10, 9, { amount: "20000.00" }), [A], AS_OF);
    assert.equal(f.net_flow_trend, -NET_FLOW_CAP);
    const g = computeFeatures(spread(1, 10, 9, { type: "Deposit", amount: "20000.00" }), [A], AS_OF);
    assert.equal(g.net_flow_trend, NET_FLOW_CAP);
});

test("days_since_last_txn is capped at 90 and measured from the window end", () => {
    const f = computeFeatures(spread(1, 3, 2), [A], AS_OF); // 12:00 SGT three days before
    assert.equal(f.days_since_last_txn, 2.5);
    assert.equal(computeFeatures([txn("2026-01-01T00:00:00Z")], [A], AS_OF).days_since_last_txn, 90);
});

test("amounts may be decimal strings or numbers, dates ISO strings or Date objects", () => {
    const asStrings = [txn("2026-10-01T00:00:00Z", { type: "Deposit", amount: "123.45" })];
    const asValues = [{ ...asStrings[0], amount: 123.45, date: new Date("2026-10-01T00:00:00Z") }];
    assert.deepEqual(computeFeatures(asStrings, [A], AS_OF), computeFeatures(asValues, [A], AS_OF));
});

test("bad input is rejected loudly, not scored as zeros", () => {
    assert.throws(() => computeFeatures([], [A], "15/10/2026"), /YYYY-MM-DD/);
    assert.throws(() => computeFeatures([txn("not a date")], [A], AS_OF), /valid timestamp/);
});
