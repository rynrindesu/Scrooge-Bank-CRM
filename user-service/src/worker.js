'use strict';
const HOUR = 60*60*1000;
const DAY = 24*HOUR;

function createWorker({db,jobs,identityQueue,recoveryAudit,importer,cloudtrailEnabled=true,now=Date.now}) {
  let busy=false, stopped=false, nextReconcile=0, nextImport=0, nextCleanup=0;
  async function safely(name, fn) {
    try { await fn(); }
    catch (e) { db.logger.warn(name,{errorName:e.name}); }
  }
  async function tick() {
    if (busy || stopped) return;
    busy=true;
    try {
      // Empty queues do not acquire database connections.
      await safely('Recovery audit queue unavailable; will retry',recoveryAudit);
      await safely('Identity queue unavailable; will retry',() => identityQueue.drain(jobs));
      if (now() >= nextReconcile) {
        nextReconcile=now()+HOUR;
        await safely('Identity reconciliation failed; will retry next hour',async () => {
          // Recover committed jobs whose notification was lost. Bound work per pass.
          for (let batch=0; batch<100; batch++) if (await jobs.drain() < 10) break;
        });
      }
      if (cloudtrailEnabled && now() >= nextImport) {
        nextImport=now()+HOUR;
        await safely('CloudTrail import failed; cursor retained',async () => {
          // Each importer call advances at most ten minutes. Catch up multiple
          // windows so an hourly schedule does not fall further behind each hour.
          for (let window=0; window<24; window++) {
            const result = await importer();
            if (!result.end || Date.parse(result.end) >= now()-5*60*1000) break;
          }
        });
      }
      if (now() >= nextCleanup) {
        nextCleanup=now()+DAY;
        await safely('Rate-limit cleanup failed; will retry next day',() =>
          db.query("DELETE FROM auth_rate_limit WHERE updated_at < now()-interval '1 day'"));
      }
    } finally { busy=false; }
  }
  return {tick,stop:() => { stopped=true; },isBusy:() => busy};
}
module.exports = {createWorker};
