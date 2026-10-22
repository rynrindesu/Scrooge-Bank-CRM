"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { psqlScriptToSql, LOCAL_PASSWORD } = require("./integration-bundle/psql-script");

const SQL_DIR = path.resolve(__dirname, "../../../../infrastructure/sql");

function tempScripts(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psql-script-"));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return dir;
}

test("the team's setup SQL becomes plain SQL: no psql command is left and the included file is inlined", () => {
    const sql = psqlScriptToSql(path.join(SQL_DIR, "setup-schemas.sql"));
    assert.doesNotMatch(sql, /^\\/m, "no line starts with a backslash command");
    assert.match(sql, /CREATE ROLE users_owner|users_owner/, "setup-users.sql was included");
    assert.match(sql, /CREATE SCHEMA IF NOT EXISTS transactions/);
});

test("local-passwords.sql: every :'variable' becomes the dummy local password, quoted", () => {
    const sql = psqlScriptToSql(path.join(SQL_DIR, "local-passwords.sql"));
    assert.doesNotMatch(sql, /^\\/m);
    assert.doesNotMatch(sql, /:'/);
    assert.match(sql, new RegExp(`ALTER ROLE transactions_svc PASSWORD '${LOCAL_PASSWORD}'`));
    assert.equal((sql.match(/ALTER ROLE \w+ PASSWORD '/g) || []).length, 7, "all seven roles");
});

test("\\ir is resolved next to the file that includes it, one level at a time", () => {
    const dir = tempScripts({
        "a.sql": "SELECT 'a';\n\\ir b.sql\n",
        "b.sql": "SELECT 'b';\n\\ir c.sql\n",
        "c.sql": "SELECT 'c';\n",
    });
    assert.equal(psqlScriptToSql(path.join(dir, "a.sql")).replace(/\n+/g, "\n").trim(), "SELECT 'a';\nSELECT 'b';\nSELECT 'c';");
});

test("only variables set with \\getenv are replaced; casts and other text are left alone", () => {
    const dir = tempScripts({ "a.sql": "\\getenv pw SOME_ENV\nSELECT :'pw', :'other', 'x'::text;\n" });
    assert.equal(psqlScriptToSql(path.join(dir, "a.sql")).trim(), `SELECT '${LOCAL_PASSWORD}', :'other', 'x'::text;`);
});

test("an unsupported psql command or a circular include fails clearly", () => {
    const dir = tempScripts({ "a.sql": "\\set x 1\n", "b.sql": "\\ir c.sql\n", "c.sql": "\\ir b.sql\n" });
    assert.throws(() => psqlScriptToSql(path.join(dir, "a.sql")), /Unsupported psql command/);
    assert.throws(() => psqlScriptToSql(path.join(dir, "b.sql")), /Circular/);
});
