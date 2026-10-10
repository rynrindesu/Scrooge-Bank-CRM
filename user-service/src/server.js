'use strict';
const db = require('@crm/shared');
const { settings } = require('./settings');
const { createIdentity } = require('./cognito');
const { createApp } = require('./app');
const { createImporter } = require('./cloudtrail');
const { createRecoveryAudit } = require('./recovery-audit');
async function main() {
  const config = settings();
  await db.query('SELECT 1 FROM "user" LIMIT 1'); // fail startup when migrations are missing
  const {app,users,jobs} = createApp({db,identity:createIdentity(config),config});
  const importer = createImporter(db,config,users);
  const recoveryAudit = createRecoveryAudit(db,config);
  if (!config.recoveryQueueUrl) db.logger.warn('Confirmed hosted recovery auditing is not configured');
  let stopped=false, busy=false, lastImport=0;
  async function tick() {
    if (stopped || busy) return;
    busy=true;
    // Keep confirmed recovery delivery independent of provisioning/CloudTrail failures.
    try { await recoveryAudit(); }
    catch { db.logger.warn('Recovery audit queue unavailable; will retry'); }
    try {
      await jobs.drain();
      if (process.env.CLOUDTRAIL_AUDIT_ENABLED !== 'false' && Date.now()-lastImport > 60000) {
        lastImport=Date.now();
        await importer();
      }
      await db.query("DELETE FROM auth_rate_limit WHERE updated_at < now()-interval '1 day'");
    } catch(e) { db.logger.warn('Background task failed',{errorName:e.name}); }
    finally { busy=false; }
  }
  const server = app.listen(config.port,config.host,() => db.logger.info('User service started',{port:config.port}));
  const timer = process.env.WORKER_ENABLED === 'false' ? null : setInterval(tick,5000);
  if (timer) void tick();
  async function shutdown() {
    if (stopped) return; stopped=true;
    if (timer) clearInterval(timer);
    const deadline = setTimeout(() => process.exit(1),15000); deadline.unref();
    await new Promise(resolve => server.close(resolve));
    while (busy) await new Promise(resolve => setTimeout(resolve,100));
    await db.closePool(); clearTimeout(deadline);
  }
  process.on('SIGTERM',shutdown); process.on('SIGINT',shutdown);
}
main().catch(e => { db.logger.error('Startup failed',{errorName:e.name,messageHint:e.message}); process.exitCode=1; });
