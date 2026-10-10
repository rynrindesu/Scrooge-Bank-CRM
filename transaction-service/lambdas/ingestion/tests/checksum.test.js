"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sha256Hex } = require("../src/transaction-file/checksum");

test("sha256Hex matches known SHA-256 values", () => {
    assert.equal(
        sha256Hex(Buffer.from("abc")),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.equal(
        sha256Hex(Buffer.alloc(0)),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
});

test("sha256Hex is 64 lowercase hex characters and stable for the same bytes", () => {
    const content = Buffer.from("transactionId,clientId\n1,2\n");
    assert.match(sha256Hex(content), /^[0-9a-f]{64}$/);
    assert.equal(sha256Hex(content), sha256Hex(Buffer.from(content)));
});

test("sha256Hex changes with any difference in the bytes", () => {
    const base = sha256Hex(Buffer.from("a,b\n1,2\n"));
    assert.notEqual(base, sha256Hex(Buffer.from("a,b\n1,3\n")));
    assert.notEqual(base, sha256Hex(Buffer.from("a,b\r\n1,2\r\n")), "line endings count");
    assert.notEqual(base, sha256Hex(Buffer.from("﻿a,b\n1,2\n")), "a BOM counts");
    assert.notEqual(base, sha256Hex(Buffer.from("a,b\n1,2")), "the trailing newline counts");
});
