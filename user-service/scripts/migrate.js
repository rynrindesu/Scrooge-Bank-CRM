'use strict';
<<<<<<< HEAD
const fs=require('node:fs/promises');
const path=require('node:path');
// Deliberately no fallback to runtime DB_SECRET_ARN. Do this before shared config loads.
async function main() {
  if (!process.env.MIGRATION_DB_SECRET_ARN) throw new Error('Set MIGRATION_DB_SECRET_ARN for users_migrator; runtime credentials cannot migrate');
  process.env.DB_SECRET_ARN=process.env.MIGRATION_DB_SECRET_ARN;
  if (process.env.DB_SCHEMA !== 'users') throw new Error('DB_SCHEMA must be users');
  const db=require('@crm/shared');
  try {await runMigrations(db);} finally {await db.closePool();}
}
async function runMigrations(db) {
  const folder=path.join(__dirname,'../migrations');
  const files=(await fs.readdir(folder)).filter(f=>/^\d+.*\.sql$/.test(f)).sort();
  await db.withTransaction(async tx=>{
    const login=(await tx.query('SELECT session_user AS name')).rows[0].name;
    if (login !== 'users_migrator') throw new Error('Migrations require users_migrator credentials; run administrator setup-users.sql first');
    await tx.query('SET LOCAL ROLE users_owner');
    await tx.query('SET LOCAL search_path = users');
    await tx.query("SET LOCAL lock_timeout = '10s'");
=======
const fs = require('node:fs/promises');
const path = require('node:path');
const { withTransaction, closePool } = require('@crm/shared');
async function main() {
  const folder = path.join(__dirname, '../migrations');
  const files = (await fs.readdir(folder)).filter(f => /^\d+.*\.sql$/.test(f)).sort();
  await withTransaction(async tx => {
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
    await tx.query('SELECT pg_advisory_xact_lock(301001)');
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now())`);
<<<<<<< HEAD
    // The old shared setup precreated audit_log. Permit its precise base columns,
    // not arbitrary incompatible tables masked by IF NOT EXISTS.
    const columns=await tx.query(`SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema='users' AND table_name='audit_log'`);
    if (columns.rowCount) {
      const required={log_id:['uuid','NO'],crud_action:['text','NO'],entity_id:['text','NO'],attribute_name:['text','YES'],
        before_value:['text','YES'],after_value:['text','YES'],agent_id:['text','NO'],date_time:['timestamp with time zone','NO']};
      for (const [name,[type,nullable]] of Object.entries(required)) {
        if (!columns.rows.some(c=>c.column_name===name && c.data_type===type && c.is_nullable===nullable))
          throw new Error('Unsupported existing audit_log definition; administrator review required');
      }
    }
    for (const name of files) {
      if ((await tx.query('SELECT 1 FROM schema_migration WHERE name=$1',[name])).rowCount) continue;
      await tx.query(await fs.readFile(path.join(folder,name),'utf8'));
      await tx.query('INSERT INTO schema_migration(name) VALUES($1)',[name]);
=======
    for (const name of files) {
      const done = await tx.query('SELECT 1 FROM schema_migration WHERE name=$1', [name]);
      if (done.rowCount) continue;
      await tx.query(await fs.readFile(path.join(folder, name), 'utf8'));
      await tx.query('INSERT INTO schema_migration(name) VALUES($1)', [name]);
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
      console.log(`Applied ${name}`);
    }
  });
}
<<<<<<< HEAD
if (require.main === module) main().catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={runMigrations};
=======
main().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(closePool);
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
