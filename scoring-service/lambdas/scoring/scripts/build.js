"use strict";
/**
 * Bundles the Lambda (src/handler.js plus @crm/shared, pg and the AWS SDK clients) into
 * dist/index.js, so dist/ runs without node_modules. Lambda handler: index.handler.
 *
 *   npm run build --workspace crm-scoring           (local runs and tests)
 *   npm run build:release --workspace crm-scoring   (for deploying)
 *
 * The stub sources read fixtures at run time, and a Lambda has no repository to read them from,
 * so they are copied next to index.js: the mock bank's accounts.json (the same accounts the mock
 * bank makes transactions from), transaction-signals.json and complaint-counts.json.
 * --release also puts the public RDS CA bundle in dist/, which the template's DB_SSL_CA points at,
 * so the Lambda verifies Aurora's certificate.
 */
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const RDS_CA_URL = "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem";
const FIXTURES = {
    "accounts.json": path.resolve(ROOT, "../../../mock-core-banking/fixtures/accounts.json"),
    "transaction-signals.json": path.join(ROOT, "fixtures", "transaction-signals.json"),
    "complaint-counts.json": path.join(ROOT, "fixtures", "complaint-counts.json"),
};

function build() {
    fs.rmSync(DIST, { recursive: true, force: true });
    esbuild.buildSync({
        entryPoints: [path.join(ROOT, "src", "handler.js")],
        outfile: path.join(DIST, "index.js"),
        bundle: true,
        platform: "node",
        target: "node22", // matches Runtime: nodejs22.x in infrastructure/scoring.yaml
        // Optional native add-on that pg only tries to load if present.
        external: ["pg-native"],
        logLevel: "warning",
    });
    for (const [name, source] of Object.entries(FIXTURES)) fs.copyFileSync(source, path.join(DIST, name));
}

/** Downloads the RDS CA bundle into dist/ and checks it looks like PEM certificates. */
async function addRdsCaBundle() {
    const res = await fetch(RDS_CA_URL);
    if (!res.ok) throw new Error(`Could not download the RDS CA bundle (HTTP ${res.status})`);
    const pem = await res.text();
    if (!pem.includes("-----BEGIN CERTIFICATE-----")) throw new Error("The RDS CA bundle is not a PEM certificate file");
    fs.writeFileSync(path.join(DIST, "global-bundle.pem"), pem);
}

if (require.main === module) {
    build();
    if (process.argv.includes("--release")) {
        addRdsCaBundle().catch((err) => {
            process.stderr.write(`${err.message}\n`);
            process.exitCode = 1;
        });
    }
}

module.exports = { build, FIXTURES };
