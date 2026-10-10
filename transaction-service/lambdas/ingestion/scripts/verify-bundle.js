"use strict";

/**
 * Verifies that the bundled Lambda can run without the repository's node_modules.
 *
 * Run:
 *   npm run build --workspace @crm/ingestion
 *   npm run verify:bundle --workspace @crm/ingestion
 *
 * The script copies dist/ into a temporary folder and checks that:
 * - Required dependencies are included in the bundle.
 * - Only expected optional modules remain external.
 * - The bundle exports a handler function.
 * - Invalid SQS events are rejected correctly.
 * - Known local development credentials are not included.
 *
 * The temporary folder is deleted after verification.
 * Use --node <path> to test with a different Node.js version.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { findRuntimeRequires, BUILTINS, EXTERNALS, DEFAULT_OUT_DIR } = require("./build");

const TEMP_PREFIX = "crm-ingestion-bundle-";

// Packages that must already be included in the bundle.
const MUST_NOT_RESOLVE = [
    "@crm/shared",
    "ssh2",
    "ssh2-sftp-client",
    "pg",
    "csv-parse",
    "@aws-sdk/client-s3",
    "@aws-sdk/client-secrets-manager",
    "cpu-features",
    "pg-native",
];

// Known local development values that must not appear in the bundle.
const FORBIDDEN_STRINGS = ["change-me-local-only", "local-dev-minio"];

/**
 * Copies the bundle into a temporary folder for isolated testing.
 * The caller is responsible for deleting the folder afterwards.
 */
function copyDistToTemp(distDir = DEFAULT_OUT_DIR) {
    if (!fs.existsSync(path.join(distDir, "index.js"))) {
        throw new Error(
            `${path.join(distDir, "index.js")} does not exist. Build it first: npm run build --workspace @crm/ingestion`,
        );
    }

    const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX)),
    );

    const copy = path.join(root, "dist");
    fs.cpSync(distDir, copy, { recursive: true });

    return { root, dist: copy };
}

/**
 * Deletes only temporary folders created by this script.
 * Prevents accidentally deleting an unrelated folder.
 */
function removeTempCopy(root) {
    const tmp = fs.realpathSync(os.tmpdir());

    if (
        path.dirname(root) !== tmp ||
        !path.basename(root).startsWith(TEMP_PREFIX)
    ) {
        throw new Error(
            `Refusing to delete ${root}: it is not a folder this script created`,
        );
    }

    fs.rmSync(root, { recursive: true, force: true });
}

/**
 * Checks whether any parent folder contains node_modules.
 * This helps ensure the bundle cannot use locally installed packages.
 */
function nodeModulesAbove(start) {
    const found = [];

    for (let dir = start; ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, "node_modules"))) {
            found.push(dir);
        }

        if (path.dirname(dir) === dir) return found;
    }
}

// Code executed in a separate Node.js process to test the bundle.
// The result uses a unique marker so it can be identified among Lambda logs.
const SMOKE_TEST = `
const out = { resolvable: [], errors: {} };
for (const name of ${JSON.stringify(MUST_NOT_RESOLVE)}) {
  try { require.resolve(name); out.resolvable.push(name); } catch {}
}
const mod = require('./dist/index.js');
out.handlerType = typeof mod.handler;
const attempt = async (label, event) => {
  try { await mod.handler(event, { awsRequestId: 'verify-bundle' }); out.errors[label] = null; }
  catch (err) { out.errors[label] = { name: err && err.name, message: err && err.message, code: err && err.code }; }
};
(async () => {
  await attempt('noRecords', {});
  await attempt('badBody', { Records: [{ messageId: 'x', body: 'not json' }] });
  console.log('__VERIFY_RESULT__' + JSON.stringify(out));
  process.exit(0);
})();
`;

/**
 * Runs the smoke test in a separate Node.js process.
 * Returns the results of loading the bundle and testing its handler.
 */
function runSmokeTest(nodeBinary, cwd) {
    const run = spawnSync(nodeBinary, ["-e", SMOKE_TEST], {
        cwd,
        // Do not inherit local credentials or other environment settings.
        env: {
            PATH: process.env.PATH,
            SERVICE_NAME: "transaction-service",
            LOG_LEVEL: "error",
        },
        encoding: "utf8",
        timeout: 60000,
    });

    const line = (run.stdout || "")
        .split("\n")
        .find((l) => l.startsWith("__VERIFY_RESULT__"));

    if (!line) {
        throw new Error(
            `The bundle did not run: ${(run.stderr || run.stdout || String(run.error || "no output")).trim().slice(0, 600)}`,
        );
    }

    return JSON.parse(line.slice("__VERIFY_RESULT__".length));
}

/**
 * Runs all checks to verify that the bundle works independently.
 *
 * Options:
 * - distDir: Location of the built bundle (default: dist/)
 * - node: Node.js executable used for testing
 *
 * Returns the overall result and the status of each check.
 */
async function verifyBundle({
    distDir = DEFAULT_OUT_DIR,
    node = process.execPath,
} = {}) {
    const checks = [];

    const check = (name, ok, detail = "") =>
        checks.push({ name, ok: Boolean(ok), detail });

    const nodeVersion = spawnSync(node, ["--version"], {
        encoding: "utf8",
    }).stdout.trim();

    const { root, dist } = copyDistToTemp(distDir);

    try {
        // Confirm the temporary copy cannot access parent node_modules folders.
        const above = nodeModulesAbove(root);
        check(
            "the copy has no node_modules above it",
            above.length === 0,
            above.join(", "),
        );

        // Check for unexpected dependencies left outside the bundle.
        const requires = await findRuntimeRequires(path.join(dist, "index.js"));

        const isOptionalAddon = (name) =>
            EXTERNALS.some(
                (p) =>
                    p === name ||
                    (p.startsWith("*") && name.endsWith(p.slice(1))),
            );

        const unexpected = requires.filter(
            (name) => !BUILTINS.has(name) && !isOptionalAddon(name),
        );

        const optional = requires.filter((name) => !BUILTINS.has(name));

        check(
            "it needs only Node built-ins and the known optional add-ons",
            unexpected.length === 0,
            unexpected.length
                ? `unexpected: ${unexpected.join(", ")}`
                : `optional add-ons: ${optional.join(", ")}`,
        );

        // Check that known development credentials were not bundled.
        const code = fs.readFileSync(path.join(dist, "index.js"), "utf8");
        const leaked = FORBIDDEN_STRINGS.filter((text) => code.includes(text));

        check(
            "it holds no local development credentials",
            leaked.length === 0,
            leaked.join(", "),
        );

        // Load the bundle in a clean process and test basic handler behaviour.
        let result = null;

        try {
            result = runSmokeTest(node, root);
        } catch (err) {
            check(
                "it loads in a clean process and exports handler",
                false,
                err.message,
            );
        }

        if (result) {
            check(
                "no required package can be found from the copy",
                result.resolvable.length === 0,
                result.resolvable.join(", "),
            );

            check(
                "it loads in a clean process and exports handler",
                result.handlerType === "function",
                `typeof handler = ${result.handlerType}`,
            );

            const noRecords = result.errors.noRecords;

            check(
                "it rejects an event without Records",
                noRecords && noRecords.message === "Invalid SQS event",
                noRecords ? noRecords.message : "did not throw",
            );

            const badBody = result.errors.badBody;

            check(
                "it rejects a message that is not JSON",
                badBody && badBody.message === "Invalid ingestion message",
                badBody ? badBody.message : "did not throw",
            );
        }
    } finally {
        // Always remove the temporary copy, even if a check fails.
        removeTempCopy(root);
    }

    return {
        ok: checks.every((c) => c.ok),
        nodeVersion,
        checks,
    };
}

/**
 * Reads command-line options, runs verification,
 * and prints the result of each check.
 */
async function main(argv = process.argv.slice(2)) {
    const { values } = parseArgs({
        args: argv,
        options: {
            dist: { type: "string" },
            node: { type: "string" },
        },
    });

    const result = await verifyBundle({
        distDir: values.dist
            ? path.resolve(values.dist)
            : DEFAULT_OUT_DIR,
        node: values.node
            ? path.resolve(values.node)
            : process.execPath,
    });

    console.log(
        `Standalone check of the bundle with Node ${result.nodeVersion}`,
    );

    for (const c of result.checks) {
        console.log(
            `  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? `  (${c.detail})` : ""}`,
        );
    }

    console.log(
        result.ok
            ? "The bundle runs on its own."
            : "The bundle does NOT run on its own.",
    );

    return result.ok ? 0 : 1;
}

// Run verification when this file is executed directly.
if (require.main === module) {
    main().then(
        (code) => process.exit(code),
        (err) => {
            console.error(err.message);
            process.exit(1);
        },
    );
}

// Export helpers for use in tests and other scripts.
module.exports = {
    verifyBundle,
    copyDistToTemp,
    removeTempCopy,
    nodeModulesAbove,
};
