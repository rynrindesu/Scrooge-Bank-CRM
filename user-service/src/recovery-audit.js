'use strict';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
function parseConfirmation(body,config) {
  let event;
  try { event=JSON.parse(body); } catch { throw new Error('InvalidRecoveryConfirmation'); }
  const keys=['version','eventId','event','userPoolId','clientId','userId','occurredAt'];
  if (!event || Array.isArray(event) || Object.keys(event).some(k=>!keys.includes(k)) ||
      event.version!==1 || event.event!=='PASSWORD_RESET' || !uuid(event.eventId) || !uuid(event.userId) ||
      event.userPoolId!==config.poolId || event.clientId!==config.clientId ||
      typeof event.occurredAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(event.occurredAt) ||
      !Number.isFinite(Date.parse(event.occurredAt)) || Date.parse(event.occurredAt)>Date.now()+60000)
    throw new Error('InvalidRecoveryConfirmation');
  return event;
}
function createRecoveryAudit(db,config,{client}={}) {
  const {SQSClient,ReceiveMessageCommand,DeleteMessageCommand}=require('@aws-sdk/client-sqs');
  const sqs=client || new SQSClient({region:config.region,maxAttempts:2});
  return async function drain() {
    if (!config.recoveryQueueUrl) return {imported:0};
    const result=await sqs.send(new ReceiveMessageCommand({QueueUrl:config.recoveryQueueUrl,MaxNumberOfMessages:10,WaitTimeSeconds:0}));
    let imported=0,failed=0;
    for (const message of result.Messages || []) {
      try {
        const event=parseConfirmation(message.Body,config);
        const inserted=await db.withTransaction(async tx=>{
          // Separate source namespace: cannot collide with CloudTrail UUIDs.
          if (!(await tx.query(`INSERT INTO recovery_audit_event(event_id) VALUES($1)
            ON CONFLICT DO NOTHING RETURNING event_id`,[event.eventId])).rowCount) return false;
          const user=(await tx.query('SELECT user_id FROM "user" WHERE user_id=$1 FOR UPDATE',[event.userId])).rows[0];
          // Don't throw away events during provisioning delays: retry, then DLQ.
          if (!user) throw new Error('RecoveryUserNotFound');
          await tx.query(`INSERT INTO audit_log(crud_action,entity_id,agent_id,after_value,date_time)
            VALUES('Create',$1,$1,$2,$3)`,[event.userId,JSON.stringify({event:'PASSWORD_RESET',result:'Success',
              evidence:'CognitoPostConfirmation',sourceEventId:event.eventId}),event.occurredAt]);
          // Late/repeated delivery must not sign out a session authenticated after reset.
          await tx.query(`UPDATE "user" SET credentials_valid_after=GREATEST(credentials_valid_after,$2)
            WHERE user_id=$1`,[event.userId,Math.floor(Date.parse(event.occurredAt)/1000)]);
          return true;
        });
        if (inserted) imported++;
        // A crash or failed delete after commit is safe: the retry is deduplicated.
        await sqs.send(new DeleteMessageCommand({QueueUrl:config.recoveryQueueUrl,ReceiptHandle:message.ReceiptHandle}));
      } catch {
        failed++;
        // Never log the raw message, SDK error, code or request body.
        db.logger.warn('Recovery audit delivery failed; retained for retry');
      }
    }
    return {imported,failed};
  };
}
module.exports={parseConfirmation,createRecoveryAudit};
