'use strict';
const {SQSClient,ReceiveMessageCommand,DeleteMessageCommand}=require('@aws-sdk/client-sqs');
const {normalized,writeEvent}=require('./cloudtrail');

function createAuditQueue(db,config,{client}={}) {
  const sqs=client || new SQSClient({region:config.region,maxAttempts:2});
  return async function drain() {
    if (!config.auditQueueUrl) return;
    const result=await sqs.send(new ReceiveMessageCommand({
      QueueUrl:config.auditQueueUrl,MaxNumberOfMessages:10,WaitTimeSeconds:0
    }),{abortSignal:AbortSignal.timeout(5000)});
    for (const message of result.Messages || []) {
      try {
        const body=JSON.parse(message.Body);
        const event=body?.version===1 && body.event && normalized(body.event,config);
        if (!event) throw new Error('InvalidAuditEvent');
        await db.withTransaction(tx=>writeEvent(tx,event));
        // Commit first. Duplicate delivery is safe through audit_import_event,
        // shared with the historical importer.
        await sqs.send(new DeleteMessageCommand({
          QueueUrl:config.auditQueueUrl,ReceiptHandle:message.ReceiptHandle
        }),{abortSignal:AbortSignal.timeout(5000)});
      } catch {
        db.logger.warn('Authentication audit delivery failed; retained for retry');
      }
    }
  };
}
module.exports={createAuditQueue};
