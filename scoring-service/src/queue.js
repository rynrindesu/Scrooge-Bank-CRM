'use strict';
/**
 * Queues an Admin recalculation on crm-scoring-queue (SCORING_QUEUE_URL), the same queue the nightly
 * schedule uses, so both triggers go through one code path in the crm-scoring Lambda.
 *
 *   queueRun({ requestedBy, clientId?, requestId? })
 *     sends { type: "run", triggeredBy: "Admin", requestedBy, clientId?, requestId? }
 *
 * The message format is the Lambda's (lambdas/scoring/src/message.js). requestId is only sent when it
 * is a UUID, because the Lambda refuses any other value.
 */
const { AppError, logger } = require('@crm/shared');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createRunQueue({ queueUrl = process.env.SCORING_QUEUE_URL, send } = {}) {
  let sendMessage = send;
  return async function queueRun({ requestedBy, clientId, requestId }) {
    if (!queueUrl) {
      logger.warn('Recalculation unavailable', { reason: 'SCORING_QUEUE_URL is not set' });
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Recalculation is not available right now. Try again later.');
    }
    if (!sendMessage) {
      // Loaded on first use, so tests and local runs without a queue never load the AWS SDK.
      const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
      const sqs = new SQSClient({});
      sendMessage = (input) => sqs.send(new SendMessageCommand(input));
    }
    const body = {
      type: 'run',
      triggeredBy: 'Admin',
      requestedBy,
      ...(clientId && { clientId }),
      ...(typeof requestId === 'string' && UUID.test(requestId) && { requestId }),
    };
    try {
      await sendMessage({ QueueUrl: queueUrl, MessageBody: JSON.stringify(body) });
    } catch (err) {
      logger.error('Could not queue a recalculation', { errorName: err && err.name });
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Recalculation could not be queued. Try again later.');
    }
    logger.info('Recalculation queued', { singleClient: Boolean(clientId) });
  };
}

module.exports = { createRunQueue };
