"use strict";

/**
 * Turns the team's database setup scripts into plain SQL that the pg client can run. Used only by the bundle test.
 *
 * Why it is needed
 *   infrastructure/sql/setup-schemas.sql and local-passwords.sql are written for the psql command-line tool. They
 *   contain psql commands (lines starting with a backslash) that the database never sees, because psql handles
 *   them itself:
 *     \ir <file>              include another SQL file, found next to the file that includes it
 *     \getenv <var> <ENV>     read an environment variable into a psql variable, used later as :'var'
 *   The test sends the scripts through the Node pg client, which only speaks plain SQL, so a backslash line
 *   reached the database and failed with: syntax error at or near "\".
 *
 * What it does
 *   Before:  \ir setup-users.sql                         After:  (the whole text of setup-users.sql)
 *            \getenv transactions_password TRANSACTIONS_DB_PASSWORD
 *            ALTER ROLE transactions_svc PASSWORD :'transactions_password';
 *                                                              ALTER ROLE transactions_svc PASSWORD 'localdev';
 *   - Includes are inlined, so one string holds the whole script.
 *   - Each :'var' set with \getenv becomes the dummy local password ('localdev', the one the test logs in with).
 *   - Any other psql command stops with a clear error, instead of reaching the database as a syntax error.
 *
 * The dummy password is for the throwaway test database only. Real passwords never appear in the repository.
 */
const fs = require("node:fs");
const path = require("node:path");

const LOCAL_PASSWORD = "localdev";

/**
 * @param {string} file       the psql script to convert
 * @param {string[]} including the files that are currently including this one (used to detect a loop)
 * @returns {string} the script as plain SQL
 */
function psqlScriptToSql(file, including = []) {
    const resolved = path.resolve(file);
    // A file that includes itself, directly or through another file, would never finish.
    if (including.includes(resolved)) throw new Error(`Circular \\ir include of ${resolved}`);

    const variables = new Set(); // names set with \getenv in this file
    const out = [];
    for (const line of fs.readFileSync(resolved, "utf8").split(/\r?\n/)) {
        const include = /^\\ir\s+(\S+)\s*$/.exec(line);
        const getenv = /^\\getenv\s+(\S+)\s+\S+\s*$/.exec(line);
        if (include) {
            // \ir <file>: replace the line with the converted contents of that file (found next to this one).
            out.push(psqlScriptToSql(path.resolve(path.dirname(resolved), include[1]), [...including, resolved]));
        } else if (getenv) {
            // \getenv <var> <ENV>: only remember the variable's name. The value is always the dummy password.
            variables.add(getenv[1]);
        } else if (line.startsWith("\\")) {
            // Any other psql command (\set, \c, ...) is not supported here, so stop with a clear message.
            throw new Error(`Unsupported psql command in ${resolved}: ${line}`);
        } else {
            out.push(line); // ordinary SQL, kept as it is
        }
    }

    // Replace :'var' with the quoted password, but only for names this file set with \getenv. Other text, such as
    // a cast like 'x'::text, is never touched.
    return out.join("\n").replace(/:'(\w+)'/g, (match, name) => (variables.has(name) ? `'${LOCAL_PASSWORD}'` : match));
}

module.exports = { psqlScriptToSql, LOCAL_PASSWORD };
