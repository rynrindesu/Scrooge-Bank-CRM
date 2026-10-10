"use strict";

/**
 * AWS Lambda entry point for scheduled and admin-triggered transaction ingestion.
 *
 * Trigger flow:
 * EventBridge (scheduled) / Admin API (manually triggered)
 *   → SQS ingestion queue
 *   → AWS Lambda (this file)
 *   → handler.js (message validation and coordination)
 *   → ingest.js (transaction ingestion workflow)
 *
 * AWS Lambda handler configuration: index.handler
 *
 * This file only wires the components together.
 * SQS message handling and ingestion logic are implemented separately.
 */

const { createHandler } = require("./src/handler");
const { processMessage } = require("./src/ingest");

// Create the Lambda handler and inject the ingestion function.
// The handler will call processMessage only after validating the SQS message.
exports.handler = createHandler({ processMessage });