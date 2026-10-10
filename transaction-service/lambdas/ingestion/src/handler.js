"use strict";

/**
 * Acts as a coordinator.
 * 
 * Handles incoming SQS trigger messages for the transaction ingestion Lambda.
 * Validates messages and passes valid ones to the ingestion function.
 *
 * Flow:
 * 1. Receive messages from SQS.
 * 2. Validate each message before processing.
 * 3. Start ingestion for valid messages.
 * 4. Log the result and throw errors when SQS should retry.
 *
 * Production uses SQS batch size 1.
 * 
 * Two kinds of failure are kept apart:
 * - Invalid message: The SQS message is malformed or contains invalid fields.
 *   Throw an error so SQS retries it and eventually sends it to the DLQ.
 *   No ingestion is performed.
 *
 * - Processing failure: If ingestion fails permanently, ingest.js records
 *   a Failed batch and returns normally (SQS considers it processed).
 *   Unexpected errors are rethrown so SQS can retry.
 */

const { runWithContext } = require("@crm/shared/context");
const { parseMessage, InvalidMessageError } = require("./message"); // calls message.js to check the message fields
const { logger: defaultLogger } = require("./logger");

// Ensure Lambda received a valid SQS event containing a Records array.
function getRecords(event) {
    if (!event || !Array.isArray(event.Records)) {
        throw new InvalidMessageError("Invalid SQS event", [
            { field: "Records", issue: "must be an array" },
        ]);
    }
    return event.Records;
}

/**
 * Create the Lambda handler with an ingestion function and logger.
 * Dependencies are passed in so they can be replaced with mocks during testing.
 *
 * @param {{ processMessage: (message: object) => Promise<void>, logger?: object }} deps
 */
function createHandler({ processMessage, logger = defaultLogger }) {

    // Validate an SQS message before processing it.
    // Use the SQS messageId for logging because the requestId may be missing or invalid.
    function validate(record, awsRequestId) {
        const messageId = record && record.messageId;

        return runWithContext({ requestId: messageId || awsRequestId }, () => {
            try {
                return parseMessage(record);
            } catch (err) {
                if (err instanceof InvalidMessageError) {
                    // Log validation details without exposing the raw message body.
                    logger.error("Invalid ingestion message", {
                        failureKind: "invalid_message",
                        messageId,
                        details: err.details,
                    });
                }
                throw err;
            }
        });
    }

    // AWS Lambda invokes this function whenever SQS delivers messages.
    return async function handler(event, lambdaContext) {
        const awsRequestId = lambdaContext && lambdaContext.awsRequestId;

        let records;
        try {
            records = getRecords(event);
        } catch (err) {
            // The entire SQS event is malformed, so processing cannot begin.
            runWithContext({ requestId: awsRequestId }, () =>
                logger.error("Invalid SQS event", {
                    failureKind: "invalid_message",
                    details: err.details,
                }),
            );
            throw err;
        }

        // Validate all records first to avoid processing a partially invalid batch.
        const messages = records.map((record) => ({
            messageId: record && record.messageId,
            message: validate(record, awsRequestId),
        }));

        // Process valid messages sequentially, using their requestId for log tracing.
        for (const { messageId, message } of messages) {
            await runWithContext({ requestId: message.requestId }, async () => {
                logger.info("Ingestion message received", {
                    messageId,
                    triggeredBy: message.triggeredBy,
                });

                try {
                    // Actual SFTP, CSV, S3 and database operations are delegated to ingest.js.
                    await processMessage(message); // Run the ingestion workflow for the validated message.
                } catch (err) {
                    // Rethrow unexpected failures so SQS retries the message.
                    // Log the error's name and code only: its message and stack can carry database or
                    // server text, including data values (for example a duplicate key's value).
                    logger.error("Ingestion processing failed", {
                        failureKind: "processing",
                        messageId,
                        errorName: err && err.name,
                        errorKind: err && err.kind, // set by our own errors (SftpError, StorageError, ...)
                        errorCode: err && err.code, // e.g. a database SQLSTATE
                    });
                    throw err;
                }

                // Returning successfully allows SQS to acknowledge the message.
                logger.info("Ingestion message processed", { messageId });
            });
        }
    };
}

module.exports = { createHandler };