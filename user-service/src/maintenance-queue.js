'use strict';
const {SQSClient,SendMessageCommand,ReceiveMessageCommand,DeleteMessageCommand,
  ChangeMessageVisibilityCommand}=require('@aws-sdk/client-sqs');

function createMaintenanceQueue(db,config,{client,heartbeatMs=60000}={}) {
  const sqs=client || new SQSClient({region:config.region,maxAttempts:2});
  const send=command=>sqs.send(command,{abortSignal:AbortSignal.timeout(5000)});
  let startupPending=false;
  async function notify(kind='maintenance') {
    if (!config.maintenanceQueueUrl) return;
    await send(new SendMessageCommand({QueueUrl:config.maintenanceQueueUrl,
      MessageBody:JSON.stringify({version:1,kind})}));
  }
  async function drain(run) {
    if (!config.maintenanceQueueUrl) return;
    if (startupPending) {
      await notify();
      startupPending=false;
    }
    const result=await send(new ReceiveMessageCommand({QueueUrl:config.maintenanceQueueUrl,
      MaxNumberOfMessages:1,WaitTimeSeconds:0}));
    for (const message of result.Messages || []) {
      let heartbeat,refresh=Promise.resolve(),leaseFailed=false;
      try {
        const body=JSON.parse(message.Body);
        if (body?.version!==1 || !['maintenance','audit-catchup'].includes(body.kind) ||
            Object.keys(body).some(k=>!['version','kind'].includes(k)))
          throw new Error('InvalidMaintenanceJob');
        heartbeat=setInterval(()=>{
          refresh=refresh.then(()=>send(new ChangeMessageVisibilityCommand({
            QueueUrl:config.maintenanceQueueUrl,ReceiptHandle:message.ReceiptHandle,VisibilityTimeout:900
          }))).catch(()=>{leaseFailed=true;});
        },heartbeatMs);
        heartbeat.unref();
        const continuation=await run(body.kind);
        clearInterval(heartbeat);await refresh;
        if (leaseFailed) throw new Error('MaintenanceLeaseLost');
        // Publish before acknowledging. Duplicate continuations are harmless:
        // importer locks, cursor and source IDs remain the source of truth.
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
