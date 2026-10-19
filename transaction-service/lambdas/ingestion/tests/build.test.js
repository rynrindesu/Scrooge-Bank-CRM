"use strict";
/**
 * Tests that the build puts the accounts file into the bundle, so the stub account lookup works when the Lambda is
 * deployed with the stack's default AccountsFixturePath (accounts.json):
 *   - the bundle folder holds an unchanged copy of the mock core-banking server's fixtures/accounts.json
 *   - the stub lookup finds it from the Lambda's working directory using just that file name, and knows the accounts in it
 * Builds into a temporary folder, so dist/ is not touched.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { build, ACCOUNTS_FIXTURE, BUNDLED_ACCOUNTS_FILE } = require("../scripts/build");
const { createStubLookup } = require("../src/accounts/stub");

async function buildIntoTempFolder(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "crm-ingestion-build-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const outDir = path.join(root, "dist");
    await build({ outDir, quiet: true });
    return outDir;
}

test("the bundle holds an unchanged copy of the mock bank's accounts.json next to index.js", async (t) => {
    const outDir = await buildIntoTempFolder(t);
    assert.ok(fs.existsSync(path.join(outDir, "index.js")));
    assert.equal(BUNDLED_ACCOUNTS_FILE, "accounts.json");
    assert.deepEqual(
        fs.readFileSync(path.join(outDir, BUNDLED_ACCOUNTS_FILE)),
        fs.readFileSync(ACCOUNTS_FIXTURE),
    );
});

test("from the Lambda's working directory the stub lookup finds the bundled file by name and knows its accounts", async (t) => {
    const outDir = await buildIntoTempFolder(t);
    const accounts = JSON.parse(fs.readFileSync(path.join(outDir, BUNDLED_ACCOUNTS_FILE), "utf8"));
    const sample = accounts[0];

    const before = process.cwd();
    process.chdir(outDir); // on AWS the working directory is the code folder, so a relative path is resolved against it
    let found;
    try {
        const lookup = createStubLookup({ fixturePath: "accounts.json" });
        found = await lookup([sample.accountId, "12345678-1234-4234-8234-123456789012"]);
    } finally {
        // Go back before the temporary folder is deleted: Windows cannot delete the folder the process is still in.
        process.chdir(before);
    }
    assert.deepEqual(Object.keys(found), [sample.accountId.toLowerCase()]);
    assert.equal(found[sample.accountId.toLowerCase()].clientId, sample.clientId);
});
