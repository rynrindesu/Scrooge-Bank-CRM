'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { build, addRdsCaBundle, RDS_CA_FILE, TARGET } = require('../scripts/build');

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

test('a release build adds the RDS CA bundle, and refuses anything that is not certificates', async (t) => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-case-summary-ca-'));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const answer = (ok, text, status = 200) => async () => ({ ok, status, text: async () => text });
  const pem = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n';

  await addRdsCaBundle({ outDir, fetchFn: answer(true, pem) });
  assert.equal(fs.readFileSync(path.join(outDir, RDS_CA_FILE), 'utf8'), pem);

  await assert.rejects(addRdsCaBundle({ outDir, fetchFn: answer(true, '<html>') }), /not a PEM/);
  await assert.rejects(addRdsCaBundle({ outDir, fetchFn: answer(false, '', 503) }), /HTTP 503/);
});

test('the stack verifies Aurora using the file a release build adds', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../../../../infrastructure/case-summary.yaml'), 'utf8');
  assert.match(template, new RegExp(`DB_SSL_CA: /var/task/${RDS_CA_FILE}`));
});
