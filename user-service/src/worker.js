'use strict';
const DAY=24*60*60*1000;

function createWorker({db,jobs,identityQueue,recoveryAudit,auditQueue,maintenanceQueue,
  importer,cloudtrailEnabled=true,now=Date.now}) {
  let busy=false,stopped=false,nextLocalMaintenance=0,localWork=null;
  async function safely(name,fn) {
    try {await fn();}
    catch (e) {db.logger.warn(name,{errorName:e.name});}
  }
  async function maintenance(kind='maintenance',reconciliation={before:new Date(now()).toISOString(),after:null}) {
    // Freeze the target for this pass. Importer transactions finish after their
    // own now()-5m horizon; comparing to a fresh clock would keep a quiet queue
    // publishing catch-up continuations forever.
    const targetThrough=now()-5*60*1000;
    let reconcileMore=false;
    if (kind==='maintenance') {
      for (let batch=0;batch<100;batch++) {
        const result=await jobs.drain(reconciliation);
        reconciliation={before:reconciliation.before,after:result.after};
        reconcileMore=result.count>=10;
        if (!reconcileMore) break;
      }
      await db.query("DELETE FROM auth_rate_limit WHERE updated_at < now()-interval '1 day'");
    }
    if (cloudtrailEnabled) {
      // Continue through the entire backlog, including >24h outages, in bounded
      // deliveries instead of imposing the old four-hour cap on each daily run.
      for (let window=0;window<6;window++) {
        const result=await importer();
        if (result.busy) throw new Error('CloudTrailImporterBusy');
        if (!result.end || Date.parse(result.end)>=targetThrough)
          return reconcileMore ? {kind:'maintenance',reconciliation} : null;
      }
      return reconcileMore ? {kind:'maintenance',reconciliation} : {kind:'audit-catchup'};
    }
    return reconcileMore ? {kind:'maintenance',reconciliation} : null;
  }
  async function tick() {
    if (busy || stopped) return;
    busy=true;
    try {
      // SQS polling itself never acquires a database connection.
      await safely('Recovery audit queue unavailable; will retry',recoveryAudit);
      await safely('Identity queue unavailable; will retry',()=>identityQueue.drain(jobs));
      if (cloudtrailEnabled) await safely('Authentication audit queue unavailable; will retry',auditQueue);
      if (maintenanceQueue) {
        await safely('Maintenance queue unavailable; will retry',()=>maintenanceQueue.drain(maintenance));
      } else if (now()>=nextLocalMaintenance) {
        // Production requires the shared queue; only local development has a
        // startup/daily clock when queues are unconfigured.
        localWork ||= {kind:'maintenance',reconciliation:{before:new Date(now()).toISOString(),after:null}};
        nextLocalMaintenance=now()+DAY;
        await safely('Local maintenance failed; retrying',async()=>{
          try {
            localWork=await maintenance(localWork.kind,localWork.reconciliation);
            if (localWork) nextLocalMaintenance=now()+5000;
          } catch (e) {nextLocalMaintenance=now()+30000;throw e;}
        });
      }
    } finally {busy=false;}
  }
  return {tick,stop:()=>{stopped=true;},isBusy:()=>busy};
}
module.exports={createWorker};
