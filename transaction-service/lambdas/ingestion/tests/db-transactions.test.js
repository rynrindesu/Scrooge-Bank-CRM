"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { findExistingTransactionIds } = require("../src/db/transactions");

// These ids contain hex letters, so writing them in upper case really changes them.
const ID1 = "abcdef00-0000-4000-8000-000000000001";
const ID2 = "abcdef00-0000-4000-8000-000000000002";
const ID3 = "abcdef00-0000-4000-8000-000000000003";

/** A fake `query` that records every call and answers with `rows`. */
function fakeQuery(rows = []) {
    const calls = [];
    const query = async (text, params) => {
        calls.push({ text, params });
        return { rows };
    };
    return { query, calls };
}

test("asks the database once for the whole list, not once per id", async () => {
    const { query, calls } = fakeQuery([]);
    await findExistingTransactionIds([ID1, ID2, ID3], { query });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, [[ID1, ID2, ID3]], "all ids travel in one array parameter");
});

test("reads only the transaction_id column from the transaction table, matching the ids as UUIDs", async () => {
    const { query, calls } = fakeQuery([]);
    await findExistingTransactionIds([ID1], { query });
    assert.equal(calls[0].text, "SELECT transaction_id FROM transaction WHERE transaction_id = ANY($1::uuid[])");
});

test("the statement only reads: it never writes", async () => {
    const { query, calls } = fakeQuery([]);
    await findExistingTransactionIds([ID1], { query });
    assert.match(calls[0].text, /^SELECT /);
    assert.doesNotMatch(calls[0].text, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
});

test("returns the ids that exist, as a set of lower-case strings", async () => {
    assert.notEqual(ID3.toUpperCase(), ID3);
    const { query } = fakeQuery([{ transaction_id: ID2 }, { transaction_id: ID3.toUpperCase() }]);
    const existing = await findExistingTransactionIds([ID1, ID2, ID3], { query });
    assert.ok(existing instanceof Set);
    assert.deepEqual([...existing].sort(), [ID2, ID3]);
});

test("returns an empty set when none of them exist", async () => {
    const { query } = fakeQuery([]);
    assert.equal((await findExistingTransactionIds([ID1], { query })).size, 0);
});

test("ids are lower-cased and de-duplicated before they are sent", async () => {
    assert.notEqual(ID1.toUpperCase(), ID1);
    const { query, calls } = fakeQuery([]);
    await findExistingTransactionIds([ID1.toUpperCase(), ID1, ID2], { query });
    assert.deepEqual(calls[0].params, [[ID1, ID2]]);
});

test("an empty list makes no query at all", async () => {
    const { query, calls } = fakeQuery([]);
    const existing = await findExistingTransactionIds([], { query });
    assert.equal(existing.size, 0);
    assert.equal(calls.length, 0);
});

test("a large file is still one query", async () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const { query, calls } = fakeQuery([]);
    await findExistingTransactionIds(ids, { query });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params[0].length, 5000);
});

test("a database failure is passed on unchanged, so the caller (and SQS) see it", async () => {
    const failure = Object.assign(new Error("connection terminated unexpectedly"), { code: "08006" });
    const query = async () => {
        throw failure;
    };
    await assert.rejects(findExistingTransactionIds([ID1], { query }), (err) => err === failure);
});
