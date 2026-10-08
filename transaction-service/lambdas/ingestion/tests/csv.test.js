"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTransactionCsv, COLUMNS } = require("../src/transaction-file/csv");
const { InvalidFileError } = require("../src/errors");

const HEADER = COLUMNS.join(",");
const ROW = (n) =>
    `00000000-0000-4000-8000-00000000000${n},aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb,Deposit,250.00,2026-10-04T08:30:00Z,Completed`;
const bytes = (text) => Buffer.from(text, "utf8");

function fileError(content) {
    try {
        parseTransactionCsv(content);
    } catch (err) {
        assert.ok(err instanceof InvalidFileError, `unexpected error: ${err}`);
        return err;
    }
    assert.fail("expected the file to be rejected");
}

test("parses a valid file into rows keyed by column name", () => {
    const { rows } = parseTransactionCsv(bytes(`${HEADER}\n${ROW(1)}\n${ROW(2)}\n`));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], {
        rowNumber: 1,
        fieldCount: 7,
        fields: {
            transactionId: "00000000-0000-4000-8000-000000000001",
            clientId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            transactionType: "Deposit",
            amount: "250.00",
            date: "2026-10-04T08:30:00Z",
            status: "Completed",
        },
    });
    assert.equal(rows[1].rowNumber, 2);
});

test("accepts the columns in any order", () => {
    const reordered = ["status", "date", "amount", "transactionType", "accountId", "clientId", "transactionId"];
    const text = `${reordered.join(",")}\nCompleted,2026-10-04T08:30:00Z,250.00,Deposit,acc,cli,txn\n`;
    const { rows } = parseTransactionCsv(bytes(text));
    assert.equal(rows[0].fields.transactionId, "txn");
    assert.equal(rows[0].fields.status, "Completed");
    assert.equal(rows[0].fields.amount, "250.00");
});

test("handles a BOM, CRLF line endings, no trailing newline and blank lines", () => {
    for (const text of [
        `﻿${HEADER}\n${ROW(1)}\n`,
        `${HEADER}\r\n${ROW(1)}\r\n`,
        `${HEADER}\n${ROW(1)}`,
        `${HEADER}\n\n${ROW(1)}\n\n`,
    ]) {
        const { rows } = parseTransactionCsv(bytes(text));
        assert.equal(rows.length, 1, JSON.stringify(text));
        assert.equal(rows[0].fields.transactionType, "Deposit");
    }
});

test("trims whitespace around header names and values", () => {
    const text = ` ${COLUMNS.join(" , ")} \n  t , c , a , Deposit , 250.00 , d , Completed \n`;
    const { rows } = parseTransactionCsv(bytes(text));
    assert.equal(rows[0].fields.transactionId, "t");
    assert.equal(rows[0].fields.amount, "250.00");
});

test("handles quoted fields containing commas and quotes", () => {
    const text = `${HEADER}\n"a,b","say ""hi""",c,Deposit,1.00,d,Completed\n`;
    const { rows } = parseTransactionCsv(bytes(text));
    assert.equal(rows[0].fields.transactionId, "a,b");
    assert.equal(rows[0].fields.clientId, 'say "hi"');
});

test("a header-only file has no rows", () => {
    assert.deepEqual(parseTransactionCsv(bytes(`${HEADER}\n`)).rows, []);
    assert.deepEqual(parseTransactionCsv(bytes(HEADER)).rows, []);
});

test("a row with the wrong number of fields is returned with no fields, not a file error", () => {
    const { rows } = parseTransactionCsv(bytes(`${HEADER}\n${ROW(1)}\na,b,c\n${ROW(2)},extra\n`));
    assert.equal(rows.length, 3);
    assert.ok(rows[0].fields);
    assert.deepEqual([rows[1].rowNumber, rows[1].fieldCount, rows[1].fields], [2, 3, null]);
    assert.deepEqual([rows[2].rowNumber, rows[2].fieldCount, rows[2].fields], [3, 8, null]);
});

test("rejects a header with a missing column", () => {
    const without = COLUMNS.filter((c) => c !== "amount").join(",");
    const err = fileError(bytes(`${without}\n`));
    assert.equal(err.kind, "header");
    assert.deepEqual(err.details.missing, ["amount"]);
});

test("rejects a header with an extra column", () => {
    const err = fileError(bytes(`${HEADER},currency\n`));
    assert.equal(err.kind, "header");
    assert.equal(err.details.unexpectedCount, 1);
});

test("rejects misspelled or wrongly-cased column names", () => {
    for (const bad of [
        HEADER.replace("transactionId", "transactionID"),
        HEADER.replace("amount", "Amount"),
        HEADER.replace("clientId", "client_id"),
        HEADER.toLowerCase(),
    ]) {
        assert.equal(fileError(bytes(`${bad}\n${ROW(1)}\n`)).kind, "header", bad);
    }
});

test("rejects a header with a repeated column", () => {
    const err = fileError(bytes(`${HEADER},amount\n`));
    assert.equal(err.kind, "header");
    assert.equal(err.details.repeatedCount, 1);
});

test("rejects a file whose first line is data rather than a header", () => {
    assert.equal(fileError(bytes(`${ROW(1)}\n${ROW(2)}\n`)).kind, "header");
});

test("rejects an empty file and a file with no header row", () => {
    assert.equal(fileError(Buffer.alloc(0)).kind, "empty");
    assert.equal(fileError(bytes("\n\n")).kind, "empty");
    assert.equal(fileError(undefined).kind, "empty");
});

test("rejects a file that is not valid UTF-8", () => {
    const err = fileError(Buffer.concat([bytes(`${HEADER}\n`), Buffer.from([0xff, 0xfe, 0x41]), bytes("\n")]));
    assert.equal(err.kind, "encoding");
});

test("rejects a structurally malformed CSV", () => {
    assert.equal(fileError(bytes(`${HEADER}\na,"unterminated,c,d,e,f,g\n`)).kind, "malformed");
    assert.equal(fileError(bytes(`${HEADER}\na,b"x,c,d,e,f,g\n`)).kind, "malformed");
});

test("file errors use fixed messages and do not repeat the file's content", () => {
    const err = fileError(bytes(`SECRET-HEADER,${HEADER}\nSECRET-ROW\n`));
    assert.doesNotMatch(`${err.message} ${JSON.stringify(err.details)}`, /SECRET/);
    const malformed = fileError(bytes(`${HEADER}\nSECRET,"oops\n`));
    assert.doesNotMatch(malformed.message, /SECRET/);
});
