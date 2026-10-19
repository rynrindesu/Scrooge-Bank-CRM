"use strict";
/**
 * Bundles the Lambda (src/handler.js plus @crm/shared, pg and the AWS SDK clients)
 * into dist/index.js, so dist/ runs without node_modules. Lambda handler: index.handler.
 *
 *   npm run build --workspace crm-extraction           (local runs and tests)
 *   npm run build:release --workspace crm-extraction   (for deploying)
 *
 * --release also puts the public RDS CA bundle in dist/, which the template's
 * DB_SSL_CA points at, so the Lambda verifies Aurora's certificate.
 */
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const ROOT = path.join(__dirname, "..");
const RDS_CA_URL = "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem";

function build() {
    esbuild.buildSync({
        entryPoints: [path.join(ROOT, "src", "handler.js")],
        outfile: path.join(ROOT, "dist", "index.js"),
        bundle: true,
        platform: "node",
        target: "node22", // matches Runtime: nodejs22.x in infrastructure/extraction.yaml
        // Optional native add-on that pg only tries to load if present.
        external: ["pg-native"],
        logLevel: "warning",
    });
}

/** Downloads the RDS CA bundle into dist/ and checks it looks like PEM certificates. */
async function addRdsCaBundle() {
    const res = await fetch(RDS_CA_URL);
    if (!res.ok) throw new Error(`Could not download the RDS CA bundle (HTTP ${res.status})`);
    const pem = await res.text();
    if (!pem.includes("-----BEGIN CERTIFICATE-----"))
        throw new Error("The RDS CA bundle is not a PEM certificate file");
    fs.writeFileSync(path.join(ROOT, "dist", "global-bundle.pem"), pem);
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

module.exports = { build };
