"use strict";
/**
 * Runs a Python 3 script with whichever interpreter exists: python3, python, or the Windows
 * launcher (py -3). Used by `npm test` and `npm run generate` so they work on Mac, Linux and Windows.
 *
 *   node scripts/run-python.js <script.py | -m module> [args...]
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const CANDIDATES = [["python3"], ["python"], ["py", "-3"]];

function runPython(args) {
    for (const [python, ...pre] of CANDIDATES) {
        const result = spawnSync(python, [...pre, ...args], { cwd: ROOT, stdio: "inherit" });
        if (result.error && result.error.code === "ENOENT") continue; // try the next name
        return result.status === null ? 1 : result.status;
    }
    process.stderr.write("Python 3 was not found (tried python3, python and py -3). Install Python 3.9 or newer.\n");
    return 1;
}

if (require.main === module) process.exit(runPython(process.argv.slice(2)));

module.exports = { runPython };
