'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { withTransaction, closePool } = require('@crm/shared');
async function main() {
  const folder = path.join(__dirname, '../migrations');
  const files = (await fs.readdir(folder)).filter(f => /^\d+.*\.sql$/.test(f)).sort();
  await withTransaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(301001)');
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now())`);
    for (const name of files) {
      const done = await tx.query('SELECT 1 FROM schema_migration WHERE name=$1', [name]);
      if (done.rowCount) continue;
      await tx.query(await fs.readFile(path.join(folder, name), 'utf8'));
      await tx.query('INSERT INTO schema_migration(name) VALUES($1)', [name]);
      console.log(`Applied ${name}`);
    }
  });
}
main().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(closePool);
