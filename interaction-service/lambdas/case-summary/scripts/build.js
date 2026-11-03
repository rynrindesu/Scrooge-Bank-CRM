'use strict';

/**
 * Bundles the case-summary Lambda and its workspace dependencies into
 * dist/index.js. The resulting directory is packaged by CloudFormation and
 * must run without the repository's node_modules directory.
 *
 *   npm run build --workspace @crm/case-summary           (local runs and tests)
 *   npm run build:release --workspace @crm/case-summary   (for deploying)
 *
 * --release also puts the public RDS CA bundle in dist/, which the template's DB_SSL_CA points at,
 * so the Lambda verifies Aurora's certificate.
 */

const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'dist');
const TARGET = 'node22';
const RDS_CA_URL = 'https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem';
const RDS_CA_FILE = 'global-bundle.pem';
const EXTERNALS = Object.freeze(['*.node', 'pg-native']);
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

function runtimeRequiresOf(metafile) {
  const names = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const imported of output.imports) {
      if (imported.external) names.add(imported.path);
    }
  }
  return [...names].sort();
}

function matchesExternal(name, pattern) {
  if (pattern === name) return true;
  if (pattern.startsWith('*')) return name.endsWith(pattern.slice(1));
  return false;
}

async function build({ outDir = DEFAULT_OUT_DIR, quiet = false } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true });
  const outFile = path.join(outDir, 'index.js');

  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, 'index.js')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: TARGET,
    external: [...EXTERNALS],
    metafile: true,
    legalComments: 'none',
    logLevel: 'warning',
  });

  const runtimeRequires = runtimeRequiresOf(result.metafile);
  const unexpectedRequires = runtimeRequires.filter((name) => (
    !BUILTINS.has(name) && !EXTERNALS.some((pattern) => matchesExternal(name, pattern))
  ));

  if (unexpectedRequires.length) {
    throw new Error(`Bundle has unexpected runtime dependencies: ${unexpectedRequires.join(', ')}`);
  }

  const summary = {
    outFile,
    bytes: fs.statSync(outFile).size,
    inputs: Object.keys(Object.values(result.metafile.outputs)[0].inputs).length,
    runtimeRequires,
    unexpectedRequires,
    warnings: result.warnings.length,
  };

  if (!quiet) {
    const sizeKb = Math.ceil(summary.bytes / 1024);
    console.log(`Built ${path.relative(ROOT, outFile)}: ${sizeKb} KB from ${summary.inputs} files (target ${TARGET}, CommonJS)`);
  }

  return summary;
}

/** Downloads the RDS CA bundle into the output folder and checks it looks like PEM certificates. */
async function addRdsCaBundle({ outDir = DEFAULT_OUT_DIR, fetchFn = fetch } = {}) {
  const res = await fetchFn(RDS_CA_URL);
  if (!res.ok) throw new Error(`Could not download the RDS CA bundle (HTTP ${res.status})`);
  const pem = await res.text();
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('The RDS CA bundle is not a PEM certificate file');
  fs.writeFileSync(path.join(outDir, RDS_CA_FILE), pem);
}

if (require.main === module) {
  build().then(() => (process.argv.includes('--release') ? addRdsCaBundle() : undefined)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { build, addRdsCaBundle, BUILTINS, DEFAULT_OUT_DIR, EXTERNALS, RDS_CA_FILE, TARGET };
