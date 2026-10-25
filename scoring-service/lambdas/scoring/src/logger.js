"use strict";

/**
 * Logger for the crm-scoring Lambda.
 *
 * Uses the team's shared JSON logger, which reads SERVICE_NAME from the environment
 * (set to "scoring-service"). Adds component: "scoring" so these logs can be filtered in CloudWatch.
 */

const { logger } = require("@crm/shared/logging");

module.exports = { logger: logger.child({ component: "scoring" }) };
