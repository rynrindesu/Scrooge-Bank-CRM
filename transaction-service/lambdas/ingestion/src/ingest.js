
"use strict";

const { logger } = require("./logger");

/**
 * Acts as a processor.
 * 
 * Processes a validated SQS trigger message for transaction ingestion.
 *
 * Currently a placeholder. The actual ingestion workflow
 * (SFTP retrieval, S3 upload, CSV validation and database updates)
 * will be implemented in later steps.
 *
 * Expected error-handling behaviour once ingestion is implemented:
 * - Return normally when processing succeeds, or when a permanent file
 *   error has been recorded as a Failed ingestion batch.
 *   Lambda then acknowledges the SQS message.
 * - Throw an error for unexpected or temporary failures, such as an
 *   unavailable database, so SQS can retry the message.
 *
 * @param {{ triggeredBy: 'EventDriven'|'Admin', requestedBy: string|null, requestId: string }} message
 */
async function processMessage(message) {
    // Log the validated trigger without performing ingestion yet.
    logger.info("Ingestion run requested; processing is not implemented yet", {
        triggeredBy: message.triggeredBy,
    });
}

module.exports = { processMessage };
