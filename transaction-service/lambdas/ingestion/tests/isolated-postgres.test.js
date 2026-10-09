"use strict";
// Unit test of how the isolated-PostgreSQL helper chooses its server programs. It needs no PostgreSQL:
// it builds fake program folders in the temp directory.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { findPostgresBinDir } = require("./integration-db/isolated-postgres");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "crm-ingestion-bin-test-"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** A folder holding empty executable files with these names. */
function folder(name, programs) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const program of programs) fs.writeFileSync(path.join(dir, program), "#!/bin/sh\n", { mode: 0o755 });
    return dir;
}

test("takes the first folder that holds initdb, pg_ctl and postgres together", () => {
    const full = folder("full", ["initdb", "pg_ctl", "postgres", "psql"]);
    assert.equal(findPostgresBinDir([full]), full);
});

test("skips a client-only folder: an initdb with no postgres beside it is not enough (Homebrew's libpq)", () => {
    const clientOnly = folder("client-only", ["initdb", "pg_ctl", "psql"]);
    const full = folder("server", ["initdb", "pg_ctl", "postgres"]);
    assert.equal(findPostgresBinDir([clientOnly, full]), full, "even though the client-only folder comes first");
});

test("never mixes programs from different folders", () => {
    const a = folder("only-initdb", ["initdb"]);
    const b = folder("only-postgres", ["postgres", "pg_ctl"]);
    assert.throws(() => findPostgresBinDir([a, b]), /Cannot find a folder holding all of the PostgreSQL server programs/);
});

test("a file that is not executable does not count", () => {
    const dir = folder("not-executable", ["initdb", "pg_ctl"]);
    fs.writeFileSync(path.join(dir, "postgres"), "x", { mode: 0o644 });
    assert.throws(() => findPostgresBinDir([dir]), /Cannot find a folder/);
});

test("folders that do not exist are skipped, and the error says what to do", () => {
    assert.throws(() => findPostgresBinDir([path.join(root, "nowhere")]), /brew install postgresql@14.*PG_BIN_DIR/s);
    assert.throws(() => findPostgresBinDir([]), /PG_BIN_DIR/);
});
