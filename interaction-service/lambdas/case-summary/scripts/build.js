'use strict';

/**
 * Bundles the case-summary Lambda and its workspace dependencies into
 * dist/index.js. The resulting directory is packaged by CloudFormation and
 * must run without the repository's node_modules directory.
 */

const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'dist');
const TARGET = 'node22';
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

if (require.main === module) {
  build().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { build, BUILTINS, DEFAULT_OUT_DIR, EXTERNALS, TARGET };
