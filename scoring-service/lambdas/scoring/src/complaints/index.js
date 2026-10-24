"use strict";

/**
 * Complaint counts: how many complaint interactions each client had in the 90 days before the
 * scoring date. They come from interaction-service (Feature 5), which doesn't exist yet.
 *
 * Two sources, one function:
 *   getComplaintCounts(clientIds, { asOfDate }) -> { [clientId]: count }
 *
 * - stub: reads synthetic counts from a JSON fixture (fixtures/complaint-counts.json).
 * - api:  asks interaction-service with callService().
 *
 * COMPLAINT_SOURCE picks one. The scoring code is the same either way, so switching to the real
 * service is a configuration change. Every requested client is in the result; a client with no
 * complaints gets 0. Client IDs are returned in lowercase.
 *
 * The count feeds computeFeatures() as complaint_count_90d. Model churn-lr-v1 does not use it yet
 * (see scoring-service/model/README.md), but the Lambda can pass it through from day one.
 */

const { ComplaintSourceError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { createStubSource } = require("./stub");
const { createApiSource } = require("./api");

const MODES = ["stub", "api"];

/**
 * Create getComplaintCounts() for the configured source.
 * A missing or unknown COMPLAINT_SOURCE fails here, before any scoring starts.
 */
function createComplaintSource({ mode = process.env.COMPLAINT_SOURCE, logger = defaultLogger, stub, api } = {}) {
    const selected = typeof mode === "string" ? mode.trim().toLowerCase() : "";

    if (!MODES.includes(selected)) {
        logger.error("COMPLAINT_SOURCE is missing or not recognised", {
            setting: "COMPLAINT_SOURCE",
            allowed: MODES,
            isSet: selected !== "",
        });
        throw new ComplaintSourceError(
            "config",
            `COMPLAINT_SOURCE must be set to ${MODES.join(" or ")}`,
            undefined,
            [{ field: "COMPLAINT_SOURCE", issue: selected === "" ? "is not set" : "is not a known source" }],
        );
    }

    const getComplaintCounts =
        selected === "stub" ? createStubSource({ logger, ...stub }) : createApiSource({ logger, ...api });

    logger.info("Complaint source ready", { mode: selected });
    return getComplaintCounts;
}

module.exports = { createComplaintSource, MODES };
