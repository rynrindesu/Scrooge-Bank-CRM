"use strict";

/**
 * Bundles the ingestion Lambda into a single file: dist/index.js.
 *
 * Run: npm run build --workspace @crm/ingestion           (local runs and tests)
 *      npm run build:release --workspace @crm/ingestion   (for deploying)
 *
 * --release also puts the public RDS CA bundle in dist/, which the template's DB_SSL_CA points at,
 * so the Lambda verifies Aurora's certificate.
 *
 * esbuild combines the Lambda code, @crm/shared, and required npm
 * dependencies so the bundle can run without node_modules.
 *
 * Optional native modules are excluded because they are not required
 * and may not work on AWS Lambda's operating system.
 *
 * When deployed to AWS, use the handler: index.handler
 */

const fs = require("node:fs");
const path = require("node:path");
const { builtinModules } = require("node:module");
const esbuild = require("esbuild");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_OUT_DIR = path.join(ROOT, "dist");

// The stub account lookup reads an accounts file at run time, and a Lambda has no repository to read it from, so the
// build copies it into the bundle. It is the same file the mock core-banking server makes its transactions from,
// so the Lambda and the server always agree on which accounts exist. The stack's AccountsFixturePath is its name.
const ACCOUNTS_FIXTURE = path.resolve(ROOT, "../../../mock-core-banking/fixtures/accounts.json");
const BUNDLED_ACCOUNTS_FILE = "accounts.json";
const RDS_CA_URL = "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem";
const RDS_CA_FILE = "global-bundle.pem";

// Optional native modules excluded from the bundle.
// The libraries can work without them using their fallback implementations.
const EXTERNALS = Object.freeze(["*.node", "cpu-features", "pg-native"]);

// Build for Node.js 20 compatibility.
const TARGET = "node20";

// Node.js built-in modules do not need to be bundled.
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

/**
 * Finds the npm package name that a file belongs to.
 *
 * Example:
 * node_modules/@aws-sdk/client-s3/dist/index.js
 * -> @aws-sdk/client-s3
 *
 * Used to report which packages contribute to the bundle size.
 */
function packageOf(inputPath) {
    const parts = inputPath.split("node_modules/");
    if (parts.length < 2) return null;

    const [first, second] = parts[parts.length - 1].split("/");
    return first.startsWith("@") ? `${first}/${second}` : first;
}

/**
 * Lists modules that the bundle still needs to load at runtime.
 *
 * These should only be Node.js built-in modules or optional
 * dependencies that were intentionally excluded.
 */
function runtimeRequiresOf(metafile) {
    const names = new Set();

    for (const output of Object.values(metafile.outputs)) {
        for (const entry of output.imports) {
            if (entry.external) names.add(entry.path);
        }
    }

    return [...names].sort();
}

/**
 * Checks an existing bundle for missing dependencies.
 *
 * esbuild analyses the bundle without writing any files.
 * This helps detect packages that were accidentally left out.
 *
 * The bundle should be checked from outside the project's node_modules
 * tree so locally installed packages cannot hide missing dependencies.
 */
async function findRuntimeRequires(file) {
    const names = new Set();

    const collect = (messages) => {
        for (const message of messages) {
            const hit = /Could not resolve "([^"]+)"/.exec(message.text);
            if (hit) names.add(hit[1]);
        }
    };

    try {
        const result = await esbuild.build({
            entryPoints: [file],
            bundle: true,
            write: false,
            platform: "node",
            format: "cjs",
            logLevel: "silent",
            metafile: true,
        });

        collect(result.warnings);

        for (const name of runtimeRequiresOf(result.metafile)) {
            names.add(name);
        }
    } catch (err) {
        if (!Array.isArray(err.errors)) throw err;
        collect(err.errors);
    }

    return [...names].sort();
}

/**
 * Calculates the bundle size and how much each package
 * contributes to the output file.
 */
function summarise(result, outFile) {
    const bytesByOrigin = new Map();
    const output = Object.values(result.metafile.outputs)[0];

    for (const [file, info] of Object.entries(output.inputs)) {
        const origin = packageOf(file) || (file.includes("shared/") ? "@crm/shared" : "this Lambda");
        bytesByOrigin.set(origin, (bytesByOrigin.get(origin) || 0) + info.bytesInOutput);
    }

    return {
        bytes: fs.statSync(outFile).size,
        inputs: Object.keys(output.inputs).length,
        byOrigin: [...bytesByOrigin.entries()].sort((a, b) => b[1] - a[1]),
    };
}

/**
 * Builds the Lambda and checks for unexpected runtime dependencies.
 *
 * Options:
 * - outDir: Output folder (default: dist/)
 * - external: Modules to exclude from the bundle
 * - quiet: Skip printing the build summary
 *
 * Returns the bundle location, size, dependency information,
 * warnings, and any unexpected runtime imports.
 */
async function build({ outDir = DEFAULT_OUT_DIR, external = EXTERNALS, quiet = false } = {}) {
    // Remove the previous bundle before creating a new one.
    fs.rmSync(outDir, { recursive: true, force: true });

    const outFile = path.join(outDir, "index.js");

    // Combine the Lambda code and required dependencies into one file.
    const result = await esbuild.build({
        entryPoints: [path.join(ROOT, "index.js")],
        outfile: outFile,
        bundle: true,
        platform: "node",
        format: "cjs",
        target: TARGET,
        external: [...external],
        metafile: true,
        legalComments: "none",
        logLevel: "warning",
    });

    // Put the accounts file next to the bundle.
    if (!fs.existsSync(ACCOUNTS_FIXTURE)) {
        throw new Error(`The accounts file for the stub lookup was not found: ${ACCOUNTS_FIXTURE}`);
    }
    const accountsFile = path.join(outDir, BUNDLED_ACCOUNTS_FILE);
    fs.copyFileSync(ACCOUNTS_FIXTURE, accountsFile);

    // Check whether any required dependencies were left outside the bundle.
    const runtimeRequires = runtimeRequiresOf(result.metafile);

    const allowed = (name) =>
        BUILTINS.has(name) ||
        external.some(
            (pattern) =>
                pattern === name ||
                (pattern.startsWith("*") && name.endsWith(pattern.slice(1))),
        );

    const unexpectedRequires = runtimeRequires.filter((name) => !allowed(name));

    const summary = {
        outFile,
        accountsFile,
        ...summarise(result, outFile),
        runtimeRequires,
        unexpectedRequires,
        warnings: result.warnings.length,
    };

    if (!quiet) report(summary);

    return summary;
}

/**
 * Prints the build results, including bundle size,
 * largest dependencies, and unexpected runtime imports.
 */
function report({ outFile, accountsFile, bytes, inputs, byOrigin, runtimeRequires, unexpectedRequires }) {
    const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

    console.log(
        `Built ${path.relative(ROOT, outFile)}: ${kb(bytes)} from ${inputs} files (target ${TARGET}, CommonJS, not minified)`,
    );

    console.log(`Included ${path.relative(ROOT, accountsFile)} for the stub account lookup`);
    console.log("Largest contributors:");

    for (const [origin, size] of byOrigin.slice(0, 6)) {
        console.log(`  ${kb(size).padStart(7)}  ${origin}`);
    }

    const nodeBuiltins = runtimeRequires.filter((name) => BUILTINS.has(name));
    const optional = runtimeRequires.filter((name) => !BUILTINS.has(name));

    console.log(`Loaded from Node itself at run time: ${nodeBuiltins.length} built-in modules`);
    console.log(
        `Optional add-ons left external (loaded only if present): ${optional.length ? optional.join(", ") : "none"}`,
    );

    if (unexpectedRequires.length) {
        console.error(
            `PROBLEM: the bundle still requires packages that will not exist in Lambda: ${unexpectedRequires.join(", ")}`,
        );
    }
}

/** Downloads the RDS CA bundle into the output folder and checks it looks like PEM certificates. */
async function addRdsCaBundle({ outDir = DEFAULT_OUT_DIR, fetchFn = fetch } = {}) {
    const res = await fetchFn(RDS_CA_URL);
    if (!res.ok) throw new Error(`Could not download the RDS CA bundle (HTTP ${res.status})`);
    const pem = await res.text();
    if (!pem.includes("-----BEGIN CERTIFICATE-----")) throw new Error("The RDS CA bundle is not a PEM certificate file");
    fs.writeFileSync(path.join(outDir, RDS_CA_FILE), pem);
}

// Run the build when this script is executed directly.
// Return a non-zero exit code if the build fails.
if (require.main === module) {
    build().then(
        async (summary) => {
            if (summary.unexpectedRequires.length > 0) process.exitCode = 1;
            if (process.argv.includes("--release")) await addRdsCaBundle();
        },
    ).catch(
        (err) => {
            console.error(err.message);
            process.exitCode = 1;
        },
    );
}

// Export helpers so verification scripts and tests can reuse them.
module.exports = { build, addRdsCaBundle, RDS_CA_FILE, findRuntimeRequires, BUILTINS, EXTERNALS, TARGET, DEFAULT_OUT_DIR, ACCOUNTS_FIXTURE, BUNDLED_ACCOUNTS_FILE };