'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { build, TARGET } = require('../scripts/build');

test('builds a standalone Node.js 22 Lambda bundle', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-case-summary-build-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const summary = await build({ outDir: path.join(tempRoot, 'dist'), quiet: true });

  assert.equal(TARGET, 'node22');
  assert.ok(fs.existsSync(summary.outFile));
  assert.ok(summary.bytes > 0);
  assert.deepEqual(summary.unexpectedRequires, []);

  const result = spawnSync(
    process.execPath,
    ['-e', "const bundle = require(process.argv[1]); if (typeof bundle.handler !== 'function') process.exit(2);", summary.outFile],
    { cwd: tempRoot, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
});
