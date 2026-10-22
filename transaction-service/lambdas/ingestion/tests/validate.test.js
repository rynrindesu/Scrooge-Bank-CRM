"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { validateRecords, parseUtcTimestamp, singaporeDate, toTransactionFields, TRANSACTION_FIELDS } = require("../src/transaction-file/validate");

const FILE_DATE = "2026-10-04";
const NOW = new Date("2026-10-05T12:00:00Z"); // after the file's day, so "future" is not in play by default
const CTX = { fileDate: FILE_DATE, now: NOW };

const ID1 = "00000000-0000-4000-8000-000000000001";
const ID2 = "00000000-0000-4000-8000-000000000002";
const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const fields = (overrides = {}) => ({
    transactionId: ID1,
    clientId: CLIENT,
    accountId: ACCOUNT,
    transactionType: "Deposit",
    amount: "250.00",
    date: "2026-10-04T08:30:00Z",
    status: "Completed",
    ...overrides,
});
const row = (rowNumber, overrides) => ({ rowNumber, fieldCount: 7, fields: fields(overrides) });

/** Validate one row and return its rejection reasons ([] when it was accepted). */
function reasonsFor(overrides, ctx = CTX) {
    const { accepted, rejected } = validateRecords([row(1, overrides)], ctx);
    if (rejected.length === 0) {
        assert.equal(accepted.length, 1);
        return [];
    }
    assert.equal(accepted.length, 0);
    return rejected[0].reasons;
}

test("accepts a valid row and normalises it", () => {
    const result = validateRecords(
        [row(1, { transactionId: ID1.toUpperCase(), clientId: CLIENT.toUpperCase() })],
        CTX,
    );
    assert.equal(result.recordsProcessed, 1);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.accepted, [
        {
            transactionId: ID1, // lower-cased
            clientId: CLIENT,
            accountId: ACCOUNT,
            transactionType: "Deposit",
            amount: "250.00", // still text
            date: "2026-10-04T08:30:00.000Z",
            status: "Completed",
            rowNumber: 1, // internal: its position in the CSV, for later rejections
        },
    ]);
});

test("accepted records keep their original CSV row number, even when other rows are rejected around them", () => {
    const result = validateRecords(
        [
            row(1, { transactionId: ID1 }),
            row(2, { amount: "bad" }), // rejected
            { rowNumber: 3, fieldCount: 2, fields: null }, // rejected, wrong field count
            row(4, { transactionId: ID2 }),
        ],
        CTX,
    );
    assert.deepEqual(result.accepted.map((r) => [r.transactionId, r.rowNumber]), [[ID1, 1], [ID2, 4]]);
    assert.deepEqual(result.rejected.map((r) => r.row), [2, 3], "rejections still use the stored `row` field");
    assert.ok(result.rejected.every((r) => !("rowNumber" in r)), "rowNumber is not part of the rejection format");
});

test("toTransactionFields keeps exactly the Transaction fields and drops rowNumber", () => {
    const [record] = validateRecords([row(7)], CTX).accepted;
    assert.equal(record.rowNumber, 7);

    const insertable = toTransactionFields(record);
    assert.deepEqual(Object.keys(insertable), TRANSACTION_FIELDS);
    assert.deepEqual(Object.keys(insertable), ["transactionId", "clientId", "accountId", "transactionType", "amount", "date", "status"]);
    assert.ok(!("rowNumber" in insertable));
    assert.equal(insertable.transactionId, ID1);
    assert.equal(record.rowNumber, 7, "the original record is not changed");
});

test("accepts both transaction types and all three statuses", () => {
    for (const transactionType of ["Deposit", "Withdrawal"]) {
        assert.deepEqual(reasonsFor({ transactionType }), []);
    }
    for (const status of ["Completed", "Pending", "Failed"]) {
        assert.deepEqual(reasonsFor({ status }), []);
    }
});

test("no rows means nothing processed", () => {
    assert.deepEqual(validateRecords([], CTX), { recordsProcessed: 0, accepted: [], rejected: [] });
});

test("rejects every required field that is blank", () => {
    for (const column of ["transactionId", "clientId", "accountId", "transactionType", "amount", "date", "status"]) {
        assert.deepEqual(reasonsFor({ [column]: "" }), [`${column}: is required`], column);
    }
});

test("rejects malformed UUIDs", () => {
    for (const column of ["transactionId", "clientId", "accountId"]) {
        for (const bad of ["not-a-uuid", "00000000-0000-4000-8000-00000000000", "00000000000040008000000000000001", "g0000000-0000-4000-8000-000000000001"]) {
            assert.deepEqual(reasonsFor({ [column]: bad }), [`${column}: must be a valid UUID`], `${column} ${bad}`);
        }
    }
});

test("rejects transaction types and statuses that are not exactly as specified", () => {
    for (const transactionType of ["deposit", "DEPOSIT", "Transfer", "Deposit ", "Withdraw"]) {
        // (the trailing space case would have been trimmed by the CSV reader, so it is only checked untrimmed here)
        assert.deepEqual(reasonsFor({ transactionType }), ["transactionType: must be Deposit or Withdrawal"], transactionType);
    }
    for (const status of ["completed", "PENDING", "Done", "Cancelled"]) {
        assert.deepEqual(reasonsFor({ status }), ["status: must be Completed, Pending or Failed"], status);
    }
});

test("accepts amounts with exactly 2 decimal places, up to numeric(15,2)", () => {
    for (const amount of ["250.00", "0.01", "1.50", "999.99", "9999999999999.99", "007.50"]) {
        assert.deepEqual(reasonsFor({ amount }), [], amount);
    }
});

test("rejects amounts that are not positive decimals with exactly 2 decimal places", () => {
    for (const amount of ["250", "250.5", "250.001", ".50", "250.", "-5.00", "+5.00", "1e3", "1,000.00", "$5.00", "5.00 SGD", "abc", "1.2.3"]) {
        const reasons = reasonsFor({ amount });
        assert.equal(reasons.length, 1, amount);
        assert.match(reasons[0], /^amount: must be a positive decimal with exactly 2 decimal places/, amount);
    }
});

test("rejects a zero amount", () => {
    for (const amount of ["0.00", "000.00"]) {
        assert.deepEqual(reasonsFor({ amount }), ["amount: must be greater than zero"], amount);
    }
});

test("rejects an amount too large for numeric(15,2)", () => {
    assert.equal(reasonsFor({ amount: "10000000000000.00" }).length, 1); // 14 digits before the point
});

test("accepts a real UTC timestamp, with or without fractional seconds", () => {
    // All inside the Singapore day of 2026-10-04 (2026-10-03T16:00:00Z to 2026-10-04T15:59:59Z).
    for (const date of ["2026-10-03T16:00:00Z", "2026-10-04T08:30:00Z", "2026-10-04T15:59:59Z", "2026-10-04T08:30:00.123Z", "2026-10-04T08:30:00.123456Z"]) {
        assert.deepEqual(reasonsFor({ date }), [], date);
    }
});

test("rejects dates that are not in the ISO 8601 UTC format", () => {
    const expected = ["date: must be a UTC timestamp like 2026-10-04T08:30:00Z"];
    for (const date of [
        "2026-10-04",
        "2026-10-04 08:30:00",
        "2026-10-04T08:30:00",
        "2026-10-04T08:30Z",
        "2026-10-04T08:30:00+08:00",
        "2026-10-04T08:30:00+00:00",
        "2026-10-04t08:30:00z",
        "04/10/2026",
        "1791099000",
        "yesterday",
    ]) {
        assert.deepEqual(reasonsFor({ date }), expected, date);
    }
});

test("rejects timestamps that do not exist", () => {
    for (const date of ["2026-02-30T08:30:00Z", "2026-13-01T08:30:00Z", "2026-10-04T24:00:00Z", "2026-10-04T08:60:00Z", "2026-10-04T08:30:60Z", "2026-10-00T08:30:00Z"]) {
        assert.deepEqual(reasonsFor({ date }), ["date: must be a UTC timestamp like 2026-10-04T08:30:00Z"], date);
    }
});

test("rejects a date in the future, but accepts exactly now", () => {
    const ctx = { fileDate: FILE_DATE, now: new Date("2026-10-04T12:00:00Z") };
    assert.deepEqual(reasonsFor({ date: "2026-10-04T12:00:00Z" }, ctx), []);
    assert.deepEqual(reasonsFor({ date: "2026-10-04T11:59:59Z" }, ctx), []);
    assert.deepEqual(reasonsFor({ date: "2026-10-04T12:00:01Z" }, ctx), ["date: must not be in the future"]);
    assert.deepEqual(reasonsFor({ date: "2026-10-04T15:59:59Z" }, ctx), ["date: must not be in the future"]); // last second of the day
});

// The file for Singapore day 2026-10-04 holds 2026-10-03T16:00:00Z to 2026-10-04T15:59:59Z.
test("rejects a date outside the Singapore day in the file name, and accepts the day's first and last second", () => {
    const wrongDay = ["date: must fall on the date in the file name (Singapore time)"];
    assert.deepEqual(reasonsFor({ date: "2026-10-03T15:59:59Z" }), wrongDay); // one second before the day
    assert.deepEqual(reasonsFor({ date: "2026-10-03T16:00:00Z" }), []); // first second of the day (00:00:00 SGT)
    assert.deepEqual(reasonsFor({ date: "2026-10-04T15:59:59Z" }), []); // last second of the day (23:59:59 SGT)
    assert.deepEqual(reasonsFor({ date: "2026-10-04T15:59:59.999Z" }), []); // still the last second
    assert.deepEqual(reasonsFor({ date: "2026-10-04T16:00:00Z" }), wrongDay); // first second of the next day
    assert.deepEqual(reasonsFor({ date: "2025-10-04T08:30:00Z" }), wrongDay); // right day and month, wrong year
});

test("a time that is still the 4th in UTC can already be the 5th in Singapore", () => {
    // 2026-10-04 20:00 UTC is 2026-10-05 04:00 in Singapore (UTC+8), so it belongs to the 2026-10-05 file.
    assert.deepEqual(reasonsFor({ date: "2026-10-04T20:00:00Z" }), [
        "date: must fall on the date in the file name (Singapore time)",
    ]);
    assert.deepEqual(reasonsFor({ date: "2026-10-04T20:00:00Z" }, { fileDate: "2026-10-05", now: NOW }), []);
    // And the other way: 2026-10-04 00:00 UTC is 08:00 on the 4th in Singapore, so it stays in the 4th.
    assert.deepEqual(reasonsFor({ date: "2026-10-04T00:00:00Z" }), []);
});

test("singaporeDate gives the Singapore calendar date, across month and year ends too", () => {
    const cases = {
        "2026-10-14T15:59:59Z": "2026-10-14",
        "2026-10-14T16:00:00Z": "2026-10-15",
        "2026-10-15T15:59:59.999Z": "2026-10-15",
        "2026-10-15T16:00:00Z": "2026-10-16",
        "2026-10-31T16:00:00Z": "2026-11-01",
        "2026-12-31T16:00:00Z": "2027-01-01",
        "2026-01-01T00:00:00Z": "2026-01-01",
    };
    for (const [instant, expected] of Object.entries(cases)) assert.equal(singaporeDate(new Date(instant)), expected, instant);
});

test("the file-name day does not depend on the machine's time zone", () => {
    const code = [
        'const { singaporeDate } = require("./src/transaction-file/validate");',
        'process.stdout.write(["2026-10-14T15:59:59Z", "2026-10-14T16:00:00Z", "2026-10-15T15:59:59Z", "2026-10-15T16:00:00Z"]',
        '.map((t) => singaporeDate(new Date(t))).join(","));',
    ].join("");
    const outputs = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati"].map((TZ) =>
        execFileSync(process.execPath, ["-e", code], { cwd: require("node:path").join(__dirname, ".."), env: { ...process.env, TZ } }).toString(),
    );
    for (const out of outputs) assert.equal(out, "2026-10-14,2026-10-15,2026-10-15,2026-10-16");
});

test("a future date on the wrong day reports both problems", () => {
    const ctx = { fileDate: FILE_DATE, now: new Date("2026-10-04T12:00:00Z") };
    assert.deepEqual(reasonsFor({ date: "2026-10-06T00:00:00Z" }, ctx), [
        "date: must not be in the future",
        "date: must fall on the date in the file name (Singapore time)",
    ]);
});

test("rejects a repeated transactionId within the file; the first occurrence is kept", () => {
    const result = validateRecords([row(1, { transactionId: ID1 }), row(2, { transactionId: ID2 }), row(3, { transactionId: ID1 })], CTX);
    assert.deepEqual(result.accepted.map((r) => r.transactionId), [ID1, ID2]);
    assert.deepEqual(result.rejected, [{ row: 3, transactionId: ID1, accountId: ACCOUNT, reasons: ["transactionId: appears earlier in this file"] }]);
});

test("repeated transactionIds are matched ignoring case", () => {
    const result = validateRecords([row(1, { transactionId: ID1 }), row(2, { transactionId: ID1.toUpperCase() })], CTX);
    assert.equal(result.accepted.length, 1);
    assert.equal(result.rejected[0].row, 2);
});

test("an earlier occurrence counts even if that row was itself rejected", () => {
    const result = validateRecords([row(1, { amount: "abc" }), row(2)], CTX);
    assert.equal(result.accepted.length, 0);
    assert.deepEqual(result.rejected.map((r) => r.row), [1, 2]);
    assert.deepEqual(result.rejected[1].reasons, ["transactionId: appears earlier in this file"]);
});

test("reports every problem in a row together", () => {
    const reasons = reasonsFor({ clientId: "x", transactionType: "Swap", amount: "-1", status: "Done", date: "nope" });
    assert.equal(reasons.length, 5);
    assert.deepEqual(reasons.map((r) => r.split(":")[0]).sort(), ["amount", "clientId", "date", "status", "transactionType"]);
});

test("a rejected row records its row number and, if it is a valid UUID, its transactionId", () => {
    const result = validateRecords(
        [row(1), row(2, { transactionId: ID2, amount: "bad" }), row(3, { transactionId: "nope", amount: "bad" })],
        CTX,
    );
    assert.deepEqual(
        result.rejected.map(({ row: n, transactionId }) => [n, transactionId]),
        [[2, ID2], [3, null]],
    );
});

test("a rejected row records its accountId only when it is a valid UUID, lower-cased, otherwise null", () => {
    const result = validateRecords(
        [
            row(1, { transactionId: ID1, accountId: ACCOUNT.toUpperCase(), amount: "bad" }),
            row(2, { transactionId: ID2, accountId: "not-an-id", amount: "bad" }),
            row(3, { transactionId: "00000000-0000-4000-8000-000000000003", accountId: "", amount: "bad" }),
        ],
        CTX,
    );
    assert.deepEqual(result.rejected.map(({ row: n, accountId }) => [n, accountId]), [[1, ACCOUNT], [2, null], [3, null]]);
    // The rejection reason still tells the Admin what was wrong with the value.
    assert.ok(result.rejected[1].reasons.includes("accountId: must be a valid UUID"));
    assert.ok(result.rejected[2].reasons.includes("accountId: is required"));
});

test("a row with the wrong number of fields is rejected with a count, and counted as processed", () => {
    const result = validateRecords([row(1), { rowNumber: 2, fieldCount: 3, fields: null }], CTX);
    assert.equal(result.recordsProcessed, 2);
    assert.equal(result.accepted.length, 1);
    assert.deepEqual(result.rejected, [{ row: 2, transactionId: null, accountId: null, reasons: ["row: expected 7 fields but found 3"] }]);
});

test("processed = accepted + rejected for a mixed file", () => {
    const rows = [row(1, { transactionId: ID1 }), row(2, { transactionId: ID2, amount: "x" }), row(3, { transactionId: "00000000-0000-4000-8000-000000000003" })];
    const result = validateRecords(rows, CTX);
    assert.equal(result.recordsProcessed, result.accepted.length + result.rejected.length);
    assert.equal(result.accepted.length, 2);
    assert.equal(result.rejected.length, 1);
});

test("rejection reasons never repeat the values from the file", () => {
    const result = validateRecords(
        [row(1, { clientId: "LEAKY-CLIENT", accountId: "LEAKY-ACCOUNT", transactionType: "LEAKY-TYPE", amount: "LEAKY-AMOUNT", date: "LEAKY-DATE", status: "LEAKY-STATUS" })],
        CTX,
    );
    assert.equal(result.rejected[0].reasons.length, 6);
    assert.doesNotMatch(JSON.stringify(result.rejected), /LEAKY/);
});

test("parseUtcTimestamp returns a Date for real timestamps and null otherwise", () => {
    assert.equal(parseUtcTimestamp("2026-10-04T08:30:00Z").toISOString(), "2026-10-04T08:30:00.000Z");
    assert.equal(parseUtcTimestamp("2024-02-29T00:00:00Z").toISOString(), "2024-02-29T00:00:00.000Z");
    assert.equal(parseUtcTimestamp("2025-02-29T00:00:00Z"), null);
    assert.equal(parseUtcTimestamp("not a date"), null);
});
