'use strict';
const {SQSClient,SendMessageCommand,ReceiveMessageCommand,DeleteMessageCommand,
  ChangeMessageVisibilityCommand}=require('@aws-sdk/client-sqs');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function reconciliationState(body,sentTimestamp) {
  if (body.reconciliation===undefined) {
    if (body.kind==='audit-catchup') return undefined;
    if (!/^\d+$/.test(sentTimestamp || '') || !Number.isFinite(Number(sentTimestamp)))
      throw new Error('InvalidMaintenanceTimestamp');
    return {before:new Date(Number(sentTimestamp)).toISOString(),after:null};
  }
  const state=body.reconciliation;
  if (body.kind!=='maintenance' || !state || typeof state!=='object' || Array.isArray(state) ||
      Object.keys(state).some(k=>!['before','after'].includes(k)) ||
      typeof state.before!=='string' || !Number.isFinite(Date.parse(state.before)) ||
      new Date(state.before).toISOString()!==state.before ||
      !/^\d+$/.test(sentTimestamp || '') || Date.parse(state.before)>Number(sentTimestamp) ||
      !(state.after===null || (typeof state.after==='string' && UUID.test(state.after))))
    throw new Error('InvalidReconciliationState');
  return state;
}

function createMaintenanceQueue(db,config,{client,heartbeatMs=60000}={}) {
  const sqs=client || new SQSClient({region:config.region,maxAttempts:2});
  const send=command=>sqs.send(command,{abortSignal:AbortSignal.timeout(5000)});
  let startupPending=false;
  async function notify(work={kind:'maintenance'}) {
    if (!config.maintenanceQueueUrl) return;
    await send(new SendMessageCommand({QueueUrl:config.maintenanceQueueUrl,
      MessageBody:JSON.stringify({version:1,...work})}));
  }
  async function drain(run) {
    if (!config.maintenanceQueueUrl) return;
    if (startupPending) {
      await notify();
      startupPending=false;
    }
    const result=await send(new ReceiveMessageCommand({QueueUrl:config.maintenanceQueueUrl,
      MaxNumberOfMessages:1,WaitTimeSeconds:0,MessageSystemAttributeNames:['SentTimestamp']}));
    for (const message of result.Messages || []) {
      let heartbeat,refresh=Promise.resolve(),leaseFailed=false;
      try {
        const body=JSON.parse(message.Body);
        if (body?.version!==1 || !['maintenance','audit-catchup'].includes(body.kind) ||
            Object.keys(body).some(k=>!['version','kind','reconciliation'].includes(k)))
          throw new Error('InvalidMaintenanceJob');
        // SQS's original send time remains stable across retries and hosts. Old
        // version-1 scheduled/startup messages need no new fields.
        const reconciliation=reconciliationState(body,message.Attributes?.SentTimestamp);
        heartbeat=setInterval(()=>{
          refresh=refresh.then(()=>send(new ChangeMessageVisibilityCommand({
            QueueUrl:config.maintenanceQueueUrl,ReceiptHandle:message.ReceiptHandle,VisibilityTimeout:900
          }))).catch(()=>{leaseFailed=true;});
        },heartbeatMs);
        heartbeat.unref();
        const continuation=await run(body.kind,reconciliation);
        clearInterval(heartbeat);await refresh;
        if (leaseFailed) throw new Error('MaintenanceLeaseLost');
        // Publish before acknowledging. Duplicate continuations are harmless:
        // the reconciliation cutoff/cursor and importer state survive task loss.
        if (continuation) await notify(continuation);
        await send(new DeleteMessageCommand({QueueUrl:config.maintenanceQueueUrl,
          ReceiptHandle:message.ReceiptHandle}));
      } catch {
        db.logger.warn('Daily maintenance delivery failed; retained for retry');
      } finally {clearInterval(heartbeat);}
    }
  }
  return {notify,drain,requestStartup:()=>{startupPending=true;}};
}
module.exports={createMaintenanceQueue};
