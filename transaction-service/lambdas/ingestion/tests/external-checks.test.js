"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
    applyExternalChecks,
    REASON_ALREADY_EXISTS,
    REASON_UNKNOWN_ACCOUNT,
    REASON_OWNERSHIP_MISMATCH,
} = require("../src/transaction-file/external-checks");
const { readTransactionFile } = require("../src/transaction-file");
const { AccountLookupError } = require("../src/errors");

const CLIENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ACCOUNT_A1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // CLIENT_A
const ACCOUNT_A2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // CLIENT_A (a closed account)
const ACCOUNT_B1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // CLIENT_B
const UNKNOWN = "12345678-1234-4234-8234-123456789012";
const tid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const KNOWN_ACCOUNTS = {
    [ACCOUNT_A1]: { clientId: CLIENT_A, accountStatus: "Active" },
    [ACCOUNT_A2]: { clientId: CLIENT_A, accountStatus: "Closed" },
    [ACCOUNT_B1]: { clientId: CLIENT_B, accountStatus: "Active" },
};

/** An accepted record as validate.js produces it, with its original CSV row number. */
const record = (n, overrides = {}) => ({
    transactionId: tid(n),
    clientId: CLIENT_A,
    accountId: ACCOUNT_A1,
    transactionType: "Deposit",
    amount: "250.00",
    date: "2026-10-04T08:30:00.000Z",
    status: "Completed",
    rowNumber: n,
    ...overrides,
});

/** Lookup and query fakes that record every call. */
function deps({ accounts = KNOWN_ACCOUNTS, existing = [] } = {}) {
    const calls = { lookups: [], existing: [] };
    return {
        calls,
        lookupAccounts: async (ids) => {
            calls.lookups.push([...ids]);
            return Object.fromEntries(ids.filter((id) => accounts[id]).map((id) => [id, accounts[id]]));
        },
        findExistingIds: async (ids) => {
            calls.existing.push([...ids]);
            return new Set(existing);
        },
    };
}

test("a record whose account exists and belongs to its client stays accepted", async () => {
    const result = await applyExternalChecks({ accepted: [record(1)], rejected: [] }, deps());
    assert.deepEqual(result.accepted, [record(1)]);
    assert.deepEqual(result.rejected, []);
});

test("an unknown account is rejected with a clear reason", async () => {
    const result = await applyExternalChecks({ accepted: [record(1, { accountId: UNKNOWN })], rejected: [] }, deps());
    assert.deepEqual(result.accepted, []);
    assert.deepEqual(result.rejected, [{ row: 1, transactionId: tid(1), accountId: UNKNOWN, reasons: ["accountId: unknown account"] }]);
});

test("an account that belongs to a different client is rejected with a clear reason", async () => {
    const result = await applyExternalChecks({ accepted: [record(1, { accountId: ACCOUNT_B1 })], rejected: [] }, deps());
    assert.deepEqual(result.rejected, [
        { row: 1, transactionId: tid(1), accountId: ACCOUNT_B1, reasons: ["accountId: does not belong to the stated clientId"] },
    ]);
});

test("the reasons are the documented, fixed texts", () => {
    assert.equal(REASON_ALREADY_EXISTS, "transactionId: already exists");
    assert.equal(REASON_UNKNOWN_ACCOUNT, "accountId: unknown account");
    assert.equal(REASON_OWNERSHIP_MISMATCH, "accountId: does not belong to the stated clientId");
});

test("many transactions on the same account are all accepted, and the account is looked up once", async () => {
    const d = deps();
    const accepted = [record(1), record(2), record(3), record(4)];
    const result = await applyExternalChecks({ accepted, rejected: [] }, d);
    assert.equal(result.accepted.length, 4);
    assert.deepEqual(d.calls.lookups, [[ACCOUNT_A1]]);
});

test("exactly one account lookup and one database query per file, whatever the number of rows", async () => {
    const d = deps();
    const accepted = Array.from({ length: 50 }, (_, i) => record(i + 1, { accountId: i % 2 ? ACCOUNT_A1 : ACCOUNT_A2 }));
    await applyExternalChecks({ accepted, rejected: [] }, d);
    assert.equal(d.calls.lookups.length, 1);
    assert.equal(d.calls.existing.length, 1);
    assert.deepEqual(d.calls.lookups[0].sort(), [ACCOUNT_A1, ACCOUNT_A2], "each distinct account once");
    assert.equal(d.calls.existing[0].length, 50, "every transaction id, in the one query");
});

test("a transaction id already in the database is rejected", async () => {
    const result = await applyExternalChecks({ accepted: [record(1), record(2)], rejected: [] }, deps({ existing: [tid(2)] }));
    assert.deepEqual(result.accepted.map((r) => r.transactionId), [tid(1)]);
    assert.deepEqual(result.rejected, [{ row: 2, transactionId: tid(2), accountId: ACCOUNT_A1, reasons: ["transactionId: already exists"] }]);
});

test("a record that breaks both checks shows both reasons, transaction first", async () => {
    const result = await applyExternalChecks(
        { accepted: [record(1, { accountId: UNKNOWN })], rejected: [] },
        deps({ existing: [tid(1)] }),
    );
    assert.deepEqual(result.rejected[0].reasons, ["transactionId: already exists", "accountId: unknown account"]);

    const mismatch = await applyExternalChecks(
        { accepted: [record(1, { accountId: ACCOUNT_B1 })], rejected: [] },
        deps({ existing: [tid(1)] }),
    );
    assert.deepEqual(mismatch.rejected[0].reasons, ["transactionId: already exists", "accountId: does not belong to the stated clientId"]);
});

test("the account's status is not a reason to reject", async () => {
    const result = await applyExternalChecks({ accepted: [record(1, { accountId: ACCOUNT_A2 })], rejected: [] }, deps());
    assert.equal(result.accepted.length, 1, "ACCOUNT_A2 is Closed, yet the transaction is accepted");
});

test("rows already rejected by the CSV rules are kept as they are and are not looked up", async () => {
    const d = deps();
    const earlier = [
        { row: 2, transactionId: tid(2), accountId: ACCOUNT_A1, reasons: ["amount: must be greater than zero"] },
        { row: 5, transactionId: null, accountId: null, reasons: ["row: expected 7 fields but found 3"] },
    ];
    const result = await applyExternalChecks({ accepted: [record(1), record(3, { accountId: UNKNOWN })], rejected: earlier }, d);
    assert.deepEqual(d.calls.lookups, [[ACCOUNT_A1, UNKNOWN]], "only the still-accepted records' accounts");
    assert.deepEqual(d.calls.existing, [[tid(1), tid(3)]]);
    assert.deepEqual(result.rejected[0], earlier[0]);
    assert.deepEqual(result.rejected[2], earlier[1]);
});

test("rejections from both stages are merged in row order and keep their original row numbers", async () => {
    const result = await applyExternalChecks(
        {
            accepted: [record(1), record(4, { accountId: UNKNOWN }), record(6, { accountId: ACCOUNT_B1 })],
            rejected: [
                { row: 2, transactionId: null, accountId: ACCOUNT_A1, reasons: ["transactionId: must be a valid UUID"] },
                { row: 5, transactionId: tid(5), accountId: ACCOUNT_A1, reasons: ["status: must be Completed, Pending or Failed"] },
            ],
        },
        deps(),
    );
    assert.deepEqual(result.rejected.map((r) => r.row), [2, 4, 5, 6]);
    assert.deepEqual(result.accepted.map((r) => r.rowNumber), [1]);
});

test("every rejection has exactly the stored format: row, transactionId, accountId, reasons", async () => {
    const result = await applyExternalChecks({ accepted: [record(3, { accountId: UNKNOWN })], rejected: [] }, deps());
    assert.deepEqual(Object.keys(result.rejected[0]), ["row", "transactionId", "accountId", "reasons"]);
    assert.ok(!("rowNumber" in result.rejected[0]));
});

test("accepted records keep rowNumber for later steps", async () => {
    const result = await applyExternalChecks({ accepted: [record(7)], rejected: [] }, deps());
    assert.equal(result.accepted[0].rowNumber, 7);
});

test("a file with nothing left to check makes no calls", async () => {
    const d = deps();
    const rejected = [{ row: 1, transactionId: null, accountId: null, reasons: ["row: expected 7 fields but found 3"] }];
    const result = await applyExternalChecks({ accepted: [], rejected }, d);
    assert.deepEqual(d.calls, { lookups: [], existing: [] });
    assert.deepEqual(result.rejected, rejected);
    assert.equal(result.stats.accountIdsLookedUp, 0);
});

test("stats count what each check did", async () => {
    const result = await applyExternalChecks(
        {
            accepted: [
                record(1),
                record(2, { accountId: UNKNOWN }),
                record(3, { accountId: ACCOUNT_B1 }),
                record(4, { accountId: ACCOUNT_B1 }),
                record(5),
            ],
            rejected: [],
        },
        deps({ existing: [tid(5)] }),
    );
    assert.deepEqual(result.stats, { accountIdsLookedUp: 3, alreadyExisting: 1, unknownAccounts: 1, ownershipMismatches: 2 });
});

test("ids are compared case-insensitively, whatever case the lookup or the database spells them in", async () => {
    const id = "abcdef00-0000-4000-8000-000000000001";
    const upperAccount = ACCOUNT_A1.toUpperCase(); // hex letters, so upper-casing really changes it
    assert.notEqual(upperAccount, ACCOUNT_A1);

    const result = await applyExternalChecks(
        { accepted: [record(1, { transactionId: id }), record(2)], rejected: [] },
        {
            lookupAccounts: async () => ({ [upperAccount]: { clientId: CLIENT_A, accountStatus: "Active" } }),
            findExistingIds: async () => new Set([id.toUpperCase()]),
        },
    );
    assert.deepEqual(result.rejected.map((r) => [r.row, r.reasons]), [[1, ["transactionId: already exists"]]], "the upper-case existing id still matches");
    assert.deepEqual(result.accepted.map((r) => r.rowNumber), [2], "an upper-case account key still matches");
});

test("an account lookup failure is passed on unchanged and nothing is returned", async () => {
    const failure = new AccountLookupError("unavailable", "The account lookup request failed");
    const d = { ...deps(), lookupAccounts: async () => { throw failure; } };
    await assert.rejects(applyExternalChecks({ accepted: [record(1)], rejected: [] }, d), (err) => err === failure);
});

test("a database failure is passed on unchanged", async () => {
    const failure = new Error("connection terminated unexpectedly");
    const d = { ...deps(), findExistingIds: async () => { throw failure; } };
    await assert.rejects(applyExternalChecks({ accepted: [record(1)], rejected: [] }, d), (err) => err === failure);
});

test("a lookup that does not return an object is an error, not 'every account unknown'", async () => {
    for (const bad of [undefined, null]) {
        const d = { ...deps(), lookupAccounts: async () => bad };
        await assert.rejects(applyExternalChecks({ accepted: [record(1)], rejected: [] }, d), TypeError);
    }
});

test("the reasons never repeat ids or any other value from the file", async () => {
    const result = await applyExternalChecks(
        { accepted: [record(1, { accountId: UNKNOWN }), record(2, { accountId: ACCOUNT_B1 }), record(3)], rejected: [] },
        deps({ existing: [tid(3)] }),
    );
    for (const entry of result.rejected) {
        for (const reason of entry.reasons) assert.doesNotMatch(reason, /[0-9a-f]{8}-[0-9a-f]{4}/i);
    }
});

// ---------------------------------------------------------------------------------------------
// From a real CSV: the CSV rules and the outside checks together, with original row numbers
// ---------------------------------------------------------------------------------------------

const HEADER = "transactionId,clientId,accountId,transactionType,amount,date,status";
const csvLine = (n, { account = ACCOUNT_A1, client = CLIENT_A, amount = "10.00", txn = tid(n) } = {}) =>
    [txn, client, account, "Deposit", amount, "2026-10-04T08:30:00Z", "Completed"].join(",");
const CTX = { fileDate: "2026-10-04", now: new Date("2026-10-06T12:00:00Z") };

test("a CSV with every kind of problem keeps each rejected row's original number", async () => {
    const content = Buffer.from(
        [
            HEADER,
            csvLine(1), //                                          row 1: fine
            csvLine(2, { amount: "oops" }), //                      row 2: CSV rule
            csvLine(3), //                                          row 3: already in the database
            csvLine(4, { account: UNKNOWN }), //                    row 4: unknown account
            csvLine(5, { account: ACCOUNT_B1 }), //                 row 5: another client's account
            "short,row", //                                         row 6: CSV rule (field count)
            csvLine(7, { txn: tid(1) }), //                         row 7: repeats row 1's id (in-file duplicate)
            csvLine(8, { account: UNKNOWN, txn: tid(3) }), //       row 8: ... fine id? no: repeats row 3's id too
            csvLine(9, { account: ACCOUNT_A2 }), //                 row 9: fine (closed account is accepted)
        ].join("\n") + "\n",
    );
    const d = deps({ existing: [tid(3)] });

    const read = readTransactionFile(content, CTX);
    const result = await applyExternalChecks(read, d);

    assert.deepEqual(result.accepted.map((r) => r.rowNumber), [1, 9]);
    assert.deepEqual(
        result.rejected.map((r) => [r.row, r.reasons]),
        [
            [2, ["amount: must be a positive decimal with exactly 2 decimal places and at most 13 digits before the point"]],
            [3, ["transactionId: already exists"]],
            [4, ["accountId: unknown account"]],
            [5, ["accountId: does not belong to the stated clientId"]],
            [6, ["row: expected 7 fields but found 2"]],
            [7, ["transactionId: appears earlier in this file"]],
            [8, ["transactionId: appears earlier in this file"]],
        ],
    );
    // Rows 2, 6, 7 and 8 failed the CSV rules, so only rows 1, 3, 4, 5 and 9 were looked up, in single calls.
    assert.equal(d.calls.lookups.length, 1);
    assert.deepEqual(d.calls.lookups[0].sort(), [ACCOUNT_A1, ACCOUNT_A2, ACCOUNT_B1, UNKNOWN].sort());
    assert.deepEqual(d.calls.existing, [[tid(1), tid(3), tid(4), tid(5), tid(9)]]);
});
