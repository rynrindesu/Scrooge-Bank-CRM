'use strict';
const { SQSClient, SendMessageCommand, ReceiveMessageCommand, DeleteMessageCommand } = require('@aws-sdk/client-sqs');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function createIdentityQueue(db, config, { client, now = Date.now } = {}) {
  const sqs = client || new SQSClient({ region:config.region, maxAttempts:2 });
  // Local development and failed sends retry known work without querying for jobs.
  // The DB record also survives task loss and is reconciled on startup/hourly.
  const pending = new Map();
  async function notify(jobId) {
    try {
      if (!config.identityQueueUrl) { pending.set(jobId,now()); return; }
      await sqs.send(new SendMessageCommand({
        QueueUrl:config.identityQueueUrl, MessageBody:JSON.stringify({jobId})
      }), {abortSignal:AbortSignal.timeout(5000)});
    } catch {
      pending.set(jobId,now());
      db.logger.warn('Identity job notification failed; retained for retry',{jobId});
    }
  }
  async function drain(jobs) {
    for (const [id] of [...pending].filter(([,due]) => due <= now()).slice(0,10)) {
      pending.set(id,now()+30000);
      const job = await jobs.processJob(id);
      if (job?.state === 'Complete') pending.delete(id);
    }
    if (!config.identityQueueUrl) return;
    const result = await sqs.send(new ReceiveMessageCommand({
      QueueUrl:config.identityQueueUrl, MaxNumberOfMessages:10, WaitTimeSeconds:0
    }), {abortSignal:AbortSignal.timeout(5000)});
    for (const message of result.Messages || []) {
      try {
        const {jobId} = JSON.parse(message.Body);
        if (typeof jobId !== 'string' || !UUID.test(jobId)) throw new Error('InvalidIdentityJob');
        const job = await jobs.processJob(jobId);
        // Keep failed/locked jobs visible for a later delivery; DB locks and
        // Complete state make duplicate delivery safe across the two tasks.
        if (job?.state === 'Complete') await sqs.send(new DeleteMessageCommand({
          QueueUrl:config.identityQueueUrl, ReceiptHandle:message.ReceiptHandle
        }), {abortSignal:AbortSignal.timeout(5000)});
      } catch {
        db.logger.warn('Identity queue delivery failed; retained for retry');
      }
    }
  }
  return {notify,drain};
}
module.exports = {createIdentityQueue};
