"use strict";
// Training and live scoring must compute features identically (ticket: "Shared features").
// The training table is built by scoring-service/model/build-dataset.js; this checks it takes its
// numbers from the same computeFeatures() the Lambda uses, and labels snapshots as documented.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const features = require("../src/model/features");
const { snapshotRows, HORIZON_DAYS } = require("../../../model/build-dataset");

const meta = { start: "2025-10-16", end: "2026-10-15" };
const A = "acct-a";
const txns = [];
for (let d = 0; d < 300; d += 1) {
    const day = new Date(Date.UTC(2025, 9, 17 + d, 4)).toISOString(); // 12:00 SGT each day
    txns.push({ accountId: A, transactionType: d % 30 === 0 ? "Deposit" : "Withdrawal", amount: d % 30 === 0 ? "4000.00" : "35.00", date: day, status: d % 17 === 0 ? "Failed" : "Completed" });
}

test("build-dataset.js imports the Lambda's own features.js", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "..", "..", "model", "build-dataset.js"), "utf8");
    assert.match(source, /require\("\.\.\/lambdas\/scoring\/src\/model\/features"\)/);
});

test("each training row holds exactly what computeFeatures returns for that client and date", () => {
    const rows = snapshotRows({ clientId: "c1", churnDate: null }, [A], txns, meta);
    assert.ok(rows.length >= 5);
    for (const [clientId, asOf, label, ...values] of rows) {
        assert.equal(clientId, "c1");
        assert.equal(label, 0);
        const expected = features.computeFeatures(txns, [A], 0, asOf);
        assert.deepEqual(values.map(Number), features.FEATURES.map((f) => expected[f]));
    }
});

test(`labels: 1 only for snapshots taken within ${HORIZON_DAYS} days before the churn date, none after it`, () => {
    const churnDate = "2026-06-01";
    const rows = snapshotRows({ clientId: "c2", churnDate }, [A], txns, meta);
    const msPerDay = 86400000;
    for (const [, asOf, label] of rows) {
        const daysToChurn = (Date.parse(churnDate) - Date.parse(asOf)) / msPerDay;
        assert.ok(daysToChurn > 0, "no snapshot on or after the churn date");
        assert.equal(label, daysToChurn <= HORIZON_DAYS ? 1 : 0, asOf);
    }
    assert.ok(rows.some((r) => r[2] === 1) && rows.some((r) => r[2] === 0));
});
