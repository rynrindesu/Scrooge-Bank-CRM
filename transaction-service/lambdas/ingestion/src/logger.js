"use strict";


/**
 * Logger for the crm-ingestion Lambda.
 *
 * Uses the team's shared JSON logger, which reads SERVICE_NAME
 * from the environment (set to "transaction-service").
 * Adds component: "ingestion" to each log entry so ingestion logs
 * can be identified and filtered in CloudWatch.
 */

const { logger } = require("@crm/shared/logging");

module.exports = { logger: logger.child({ component: "ingestion" }) };
