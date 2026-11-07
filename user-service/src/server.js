'use strict';
const db = require('@crm/shared');
const { settings } = require('./settings');
const { createIdentity } = require('./cognito');
const { createApp } = require('./app');
const { createImporter } = require('./cloudtrail');
const { createRecoveryAudit } = require('./recovery-audit');
const { createIdentityQueue } = require('./identity-queue');
const { createWorker } = require('./worker');
const { createAuditQueue } = require('./audit-queue');
const { createMaintenanceQueue } = require('./maintenance-queue');
async function main() {
  const config = settings();
  await db.query('SELECT 1 FROM "user" LIMIT 1'); // fail startup when migrations are missing
  const identityQueue = createIdentityQueue(db,config);
  const {app,users,jobs} = createApp({db,identity:createIdentity(config),config,notifyIdentityJob:identityQueue.notify});
  const importer = createImporter(db,config,users);
  const recoveryAudit = createRecoveryAudit(db,config);
  const auditQueue = createAuditQueue(db,config);
  const maintenanceQueue = config.maintenanceQueueUrl ? createMaintenanceQueue(db,config) : null;
  if (!config.recoveryQueueUrl) db.logger.warn('Confirmed hosted recovery auditing is not configured');
  const worker = createWorker({db,jobs,identityQueue,recoveryAudit,auditQueue,maintenanceQueue,importer,
    cloudtrailEnabled:process.env.CLOUDTRAIL_AUDIT_ENABLED !== 'false'});
  if (process.env.WORKER_ENABLED !== 'false' && maintenanceQueue) maintenanceQueue.requestStartup();
  let stopped=false;
  const server = db.createServer(app).listen(config.port,config.host,() => db.logger.info('User service started',{port:config.port}));
  const timer = process.env.WORKER_ENABLED === 'false' ? null : setInterval(worker.tick,5000);
  if (timer) void worker.tick();
  async function shutdown() {
    if (stopped) return; stopped=true;
    if (timer) clearInterval(timer);
    worker.stop();
    const deadline = setTimeout(() => process.exit(1),15000); deadline.unref();
    await new Promise(resolve => server.close(resolve));
    while (worker.isBusy()) await new Promise(resolve => setTimeout(resolve,100));
    await db.closePool(); clearTimeout(deadline);
  }
  process.on('SIGTERM',shutdown); process.on('SIGINT',shutdown);
}
main().catch(e => { db.logger.error('Startup failed',{errorName:e.name,messageHint:e.message}); process.exitCode=1; });
