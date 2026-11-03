'use strict';

const { runWithContext } = require('@crm/shared/context');
const { logger: defaultLogger } = require('@crm/shared/logging');

// Keep equal to maxReceiveCount on the queue in infrastructure/case-summary.yaml.
const MAX_ATTEMPTS = 2;
const FAILURE_REASON = 'The summary could not be generated';

function createHandler({ processSummary, markFailed = async () => {}, isPermanent = () => false, logger = defaultLogger }) {
  return async function handler(event, context) {
    if (!event || !Array.isArray(event.Records)) {
      throw new Error('Invalid SQS event: Records must be an array');
    }

    for (const record of event.Records) {
      let msg;
      try {
        msg = JSON.parse(record.body);
      } catch {
        throw new Error('Invalid SQS message: body is not valid JSON');
      }

      if (!msg.clientId) {
        throw new Error('Invalid SQS message: clientId is required');
      }

      const requestId = msg.requestId || (context && context.awsRequestId);

      await runWithContext({ requestId }, async () => {
        logger.info('Case summary requested', { clientId: msg.clientId });
        const attempt = Number(record.attributes?.ApproximateReceiveCount || 1);
        try {
          await processSummary({ clientId: msg.clientId, insightId: msg.insightId });
        } catch (err) {
          const permanent = isPermanent(err);
          logger.error('Case summary generation failed', {
            clientId: msg.clientId,
            errorName: err?.name,
            errorCode: err?.code,
          });
          // The agent sees Failed once retrying cannot help or the retries have run out.
          if (msg.insightId && (permanent || attempt >= MAX_ATTEMPTS)) {
            await markFailed({ insightId: msg.insightId, reason: FAILURE_REASON });
          }
          if (permanent) return;
          throw err;
        }
        logger.info('Case summary complete', { clientId: msg.clientId });
      });
    }
  };
}

module.exports = { createHandler };
