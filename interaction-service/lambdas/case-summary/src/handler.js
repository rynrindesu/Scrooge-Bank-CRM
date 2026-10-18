'use strict';

const { runWithContext } = require('@crm/shared/context');
const { logger: defaultLogger } = require('@crm/shared/logging');

function createHandler({ processSummary, logger = defaultLogger }) {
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
        try {
          await processSummary({ clientId: msg.clientId });
        } catch (err) {
          logger.error('Case summary generation failed', {
            clientId: msg.clientId,
            errorName: err?.name,
            errorCode: err?.code,
          });
          throw err;
        }
        logger.info('Case summary complete', { clientId: msg.clientId });
      });
    }
  };
}

module.exports = { createHandler };
