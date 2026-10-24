'use strict';
/**
 * Puts the same "start an ingestion run" message on the crm-ingestion queue that the daily schedule sends, but sent
 * when an Admin asks, so a manual run goes through the same Lambda and the same logic. The Lambda is never called directly.
 *
 * The queue address comes from INGESTION_QUEUE_URL (in AWS: the crm-ingestion-QueueUrl export). The AWS client is made
 * on first use, and can be replaced in tests. If the queue is not set up or SQS fails, the caller gets one safe
 * DEPENDENCY_UNAVAILABLE error and the details go to the log (never the message body or any user data).
 */
const { AppError, logger } = require('@crm/shared');

const QUEUE_ERROR_MESSAGE = 'Ingestion could not be queued. Try again later.';

function createIngestionQueue({ queueUrl, client } = {}) {
  let sqs = client;
  return {
    async send(message) {
      const url = queueUrl || process.env.INGESTION_QUEUE_URL;
      if (!url) {
        logger.error('Ingestion queue is not configured', { setting: 'INGESTION_QUEUE_URL' });
        throw new AppError('DEPENDENCY_UNAVAILABLE', QUEUE_ERROR_MESSAGE);
      }
      try {
        const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
        sqs = sqs || new SQSClient({ region: process.env.AWS_REGION });
        await sqs.send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify(message) }));
      } catch (err) {
        logger.error('Ingestion message could not be queued', { errorName: err && err.name });
        throw new AppError('DEPENDENCY_UNAVAILABLE', QUEUE_ERROR_MESSAGE);
      }
    },
  };
}

module.exports = { createIngestionQueue, QUEUE_ERROR_MESSAGE };
