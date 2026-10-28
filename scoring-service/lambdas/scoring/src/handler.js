"use strict";

/**
 * crm-scoring Lambda entry point (index.handler in the bundle).
 *
 * Triggered by crm-scoring-queue (batch size 1). Two kinds of message (src/message.js):
 * "run" starts a scoring run and queues its pages; "page" scores one page of 100 clients.
 * Throwing makes SQS redeliver the message; after 3 receives it goes to crm-scoring-dlq.
 * A malformed message is logged by field name only (never its values) and thrown, so it ends
 * up in the DLQ for someone to look at.
 */

const { runWithContext } = require("@crm/shared/context");
const { parseMessage, InvalidMessageError } = require("./message");
const { startRun, scorePage, defaultDeps } = require("./run");
const { logger: defaultLogger } = require("./logger");

function createHandler({ deps: given, logger = defaultLogger } = {}) {
    let deps = given;
    return async function handler(event, context = {}) {
        // Built on first use, so a misconfiguration shows up as a failed message, not a broken import.
        if (!deps) deps = defaultDeps();
        for (const record of (event && event.Records) || []) {
            const messageId = record && record.messageId;
            let message;
            try {
                message = parseMessage(record);
            } catch (err) {
                runWithContext({ requestId: messageId || context.awsRequestId }, () => {
                    if (err instanceof InvalidMessageError) logger.error("Invalid scoring message", { failureKind: "invalid_message", messageId, details: err.details });
                });
                throw err;
            }
            await runWithContext({ requestId: message.requestId || messageId || context.awsRequestId }, () =>
                message.type === "run" ? startRun(message, { messageId }, deps) : scorePage(message, deps));
        }
    };
}

module.exports = { handler: createHandler(), createHandler };
