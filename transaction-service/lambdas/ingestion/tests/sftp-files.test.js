"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { fileDateFromName, selectTransactionFiles, selectUnsupportedFiles } = require("../src/sftp/files");

const file = (name, type = "-") => ({ name, type });

test("reads the date from a transaction file name", () => {
    assert.equal(fileDateFromName("transactions_20261004.csv"), "2026-10-04");
    assert.equal(fileDateFromName("transactions_20240229.csv"), "2024-02-29"); // leap day
});

test("rejects names that are not transactions_YYYYMMDD.csv, or whose date does not exist", () => {
    for (const name of [
        "transactions_2026104.csv",
        "transactions_202610040.csv",
        "transactions_20261004.csv.bak",
        "transactions_20261004.CSV",
        "Transactions_20261004.csv",
        "transactions_20261004.txt",
        "transactions-20261004.csv",
        "prefix_transactions_20261004.csv",
        "transactions_20261340.csv", // month 13
        "transactions_20260230.csv", // Feb 30
        "transactions_20250229.csv", // not a leap year
        "transactions_00000000.csv",
        "../transactions_20261004.csv",
        "sub/transactions_20261004.csv",
        "",
    ]) {
        assert.equal(fileDateFromName(name), null, name);
    }
});

test("selects transaction files, oldest first, whatever order the server lists them in", () => {
    const listing = [
        file("transactions_20261003.csv"),
        file("transactions_20261001.csv"),
        file("transactions_20261005.csv"),
        file("transactions_20261002.csv"),
    ];
    assert.deepEqual(
        selectTransactionFiles(listing).map((f) => f.name),
        [
            "transactions_20261001.csv",
            "transactions_20261002.csv",
            "transactions_20261003.csv",
            "transactions_20261005.csv",
        ],
    );
});

test("orders correctly across month and year boundaries", () => {
    const names = selectTransactionFiles([
        file("transactions_20270102.csv"),
        file("transactions_20261231.csv"),
        file("transactions_20260131.csv"),
        file("transactions_20260201.csv"),
        file("transactions_20270101.csv"),
    ]).map((f) => f.name);
    assert.deepEqual(names, [
        "transactions_20260131.csv",
        "transactions_20260201.csv",
        "transactions_20261231.csv",
        "transactions_20270101.csv",
        "transactions_20270102.csv",
    ]);
});

test("returns each file's name and the date in it", () => {
    assert.deepEqual(selectTransactionFiles([file("transactions_20261004.csv")]), [
        { name: "transactions_20261004.csv", fileDate: "2026-10-04" },
    ]);
});

test("ignores directories, symlinks and unrelated files", () => {
    const selected = selectTransactionFiles([
        file("transactions_20261004.csv", "d"), // a directory with a matching name
        file("transactions_20261005.csv", "l"), // a symlink
        file("transactions_20261006.csv.bak"),
        file("notes.txt"),
        file("archive", "d"),
        file("transactions_20261007.csv"),
        null,
        undefined,
    ]);
    assert.deepEqual(
        selected.map((f) => f.name),
        ["transactions_20261007.csv"],
    );
});

test("returns an empty list when nothing matches, and does not modify its input", () => {
    assert.deepEqual(selectTransactionFiles([]), []);
    assert.deepEqual(selectTransactionFiles([file("readme.md")]), []);

    const listing = [file("transactions_20261002.csv"), file("transactions_20261001.csv")];
    const before = JSON.stringify(listing);
    selectTransactionFiles(listing);
    assert.equal(JSON.stringify(listing), before);
});


test("unsupported files are the regular files that are not transaction files, by name", () => {
    const entries = [
        file("transactions_20261001.csv"),
        file("transactions_20261340.csv"), // a date that does not exist
        file("Transactions_20261007.csv"), // wrong case
        file("transactions_20261002.xlsx"),
        file("notes.txt"),
        file("archive", "d"), // a directory
        file("transactions_20261003.csv", "l"), // a link
    ];
    assert.deepEqual(selectUnsupportedFiles(entries), [
        { name: "Transactions_20261007.csv" },
        { name: "notes.txt" },
        { name: "transactions_20261002.xlsx" },
        { name: "transactions_20261340.csv" },
    ]);
});

test("a .tmp file is still being written by the server, so it is not reported as unsupported", () => {
    assert.deepEqual(selectUnsupportedFiles([file("transactions_20261004.csv.tmp"), file("upload.TMP")]), []);
});

test("no unsupported files, and entries that are not objects with a name, give an empty list", () => {
    assert.deepEqual(selectUnsupportedFiles([file("transactions_20261004.csv")]), []);
    assert.deepEqual(selectUnsupportedFiles([null, undefined, { type: "-" }, { name: 5, type: "-" }]), []);
    assert.deepEqual(selectUnsupportedFiles([]), []);
});

test("the two selections never overlap: a regular file is transaction, unsupported, or a .tmp, never two", () => {
    const entries = [file("transactions_20261004.csv"), file("x.txt"), file("transactions_20261340.csv"), file("a.tmp")];
    const names = (list) => list.map((e) => e.name);
    const transaction = names(selectTransactionFiles(entries));
    const unsupported = names(selectUnsupportedFiles(entries));
    assert.deepEqual(transaction, ["transactions_20261004.csv"]);
    assert.deepEqual(unsupported, ["transactions_20261340.csv", "x.txt"]);
    assert.deepEqual(transaction.filter((n) => unsupported.includes(n)), []);
});
