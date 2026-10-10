"use strict";
/**
 * crm-extraction Lambda entry point (index.handler in the bundle).
 *
 * Triggered by crm-extraction-queue (batch size 1). Each SQS message body is an
 * S3 event notification for an upload under onboarding/. This only unpacks the
 * event; all logic is in runExtraction(). Throwing makes SQS retry the message;
 * after 3 receives it goes to crm-extraction-dlq.
 */
const { runWithContext } = require("@crm/shared/context");
const { logger } = require("@crm/shared/logging");
const { runExtraction } = require("./extraction");

/** S3 event keys are URL-encoded, with spaces as "+". */
function decodeS3Key(key) {
    return decodeURIComponent(String(key).replace(/\+/g, " "));
}

function createHandler(run = runExtraction) {
    return async function handler(event, context = {}) {
        for (const record of (event && event.Records) || []) {
            const receiveCount = Number(record.attributes && record.attributes.ApproximateReceiveCount) || 1;
            const notification = JSON.parse(record.body);
            await runWithContext({ requestId: context.awsRequestId }, async () => {
                // S3 sends this once when the bucket notification is first configured.
                if (notification.Event === "s3:TestEvent") {
                    logger.info("Ignoring s3:TestEvent");
                    return;
                }
                for (const s3Record of notification.Records || []) {
                    await run(s3Record.s3.bucket.name, decodeS3Key(s3Record.s3.object.key), { receiveCount });
                }
            });
        }
    };
}

module.exports = { handler: createHandler(), createHandler, decodeS3Key };
