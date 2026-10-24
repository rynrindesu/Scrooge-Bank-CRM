"use strict";

/**
 * Complaint counts from interaction-service (COMPLAINT_SOURCE=api).
 *
 * Request (one per batch of up to BATCH_SIZE clients; interaction-service rejects more than 100):
 *   POST {INTERACTION_SERVICE_URL}/api/interactions/complaint-counts
 *   Body: { since: "<ISO>", clientIds: [...] }
 * Response:
 *   { items: [{ clientId, complaintCount }] }   (clients with no complaints are left out)
 *
 * since is the start of the same 90-day window computeFeatures() uses: 00:00 Singapore time 90 days
 * before asOfDate. The endpoint has no end date, so complaints logged after 00:00 on asOfDate are
 * counted too. For the nightly run (asOfDate = today) that is at most a couple of hours.
 *
 * Contract: interaction-service app.js, POST /api/interactions/complaint-counts (IDT-82/85). If it
 * changes, change BATCH_SIZE, buildRequest() and parseCountsResponse() only.
 */

const { callService: sharedCallService } = require("@crm/shared/http-client");
const { ComplaintSourceError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { sgtMidnight, WINDOW_DAYS } = require("../model/features");
const { normaliseClientIds } = require("./validate");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REPORTED_PROBLEMS = 20;
const BATCH_SIZE = 100; // interaction-service returns 400 for more than 100 clientIds
const REQUIRED_SETTINGS = ["INTERACTION_SERVICE_URL", "COGNITO_TOKEN_URL", "SERVICE_CLIENT_SECRET_ARN"];

/** The request body for one batch. */
function buildRequest(clientIds, asOfDate) {
    return {
        since: new Date(sgtMidnight(asOfDate, -WINDOW_DAYS)).toISOString(),
        clientIds,
    };
}

/**
 * Expected response: { items: [{ clientId, complaintCount }] }. Clients with no complaints are left
 * out. Returns Map clientId -> count.
 */
function parseCountsResponse(body) {
    const problems = [];
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
    };
    const fail = () => {
        throw new ComplaintSourceError(
            "invalid_response",
            "The complaint counts response was not in the expected format",
            undefined,
            problems,
        );
    };

    if (body === null || typeof body !== "object" || !Array.isArray(body.items)) {
        report(null, "items", "must be a list in the response body");
        fail();
    }

    const counts = new Map();
    body.items.forEach((entry, index) => {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
            report(index, "(entry)", "must be an object");
            return;
        }
        const idIsValid = typeof entry.clientId === "string" && UUID.test(entry.clientId);
        const countIsValid = Number.isInteger(entry.complaintCount) && entry.complaintCount >= 0;
        if (!idIsValid) report(index, "clientId", "must be a valid UUID");
        if (!countIsValid) report(index, "complaintCount", "must be a whole number, 0 or more");
        if (!idIsValid || !countIsValid) return;

        const clientId = entry.clientId.toLowerCase();
        if (counts.has(clientId)) {
            report(index, "clientId", "appears more than once");
            return;
        }
        counts.set(clientId, entry.complaintCount);
    });

    if (problems.length > 0) fail();
    return counts;
}

/** Only the error's name and code: interaction-service messages could contain client details. */
function describeCause(cause) {
    return { causeName: cause && cause.name, causeCode: cause && cause.code };
}

/**
 * getComplaintCounts() backed by interaction-service. Settings are checked here, so a
 * misconfigured Lambda fails before scoring anything. Tests pass their own env and callService.
 */
function createApiSource({ env = process.env, callService = sharedCallService, logger = defaultLogger } = {}) {
    const missing = REQUIRED_SETTINGS.filter((name) => String(env[name] || "").trim() === "");
    if (missing.length > 0) {
        logger.error("Complaint counts API is not configured", { missingSettings: missing });
        throw new ComplaintSourceError(
            "config",
            "The complaint counts service is not configured",
            undefined,
            missing.map((name) => ({ field: name, issue: "is not set" })),
        );
    }

    const baseUrl = env.INTERACTION_SERVICE_URL.trim().replace(/\/+$/, "");
    try {
        new URL(baseUrl); // eslint-disable-line no-new
    } catch (cause) {
        logger.error("Complaint counts API is not configured", { invalidSetting: "INTERACTION_SERVICE_URL" });
        throw new ComplaintSourceError("config", "The complaint counts service URL is not valid", cause, [
            { field: "INTERACTION_SERVICE_URL", issue: "must be a URL" },
        ]);
    }

    return async function getComplaintCounts(clientIds, { asOfDate } = {}) {
        const requested = normaliseClientIds(clientIds);
        // interaction-service casts clientIds to uuid[], so a non-UUID would fail the whole batch there.
        const notUuid = requested.findIndex((id) => !UUID.test(id));
        if (notUuid !== -1) {
            throw new ComplaintSourceError("invalid_request", "Every client ID must be a UUID", undefined, [
                { index: notUuid, field: "clientIds", issue: "must be a UUID" },
            ]);
        }
        if (typeof asOfDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
            throw new ComplaintSourceError("invalid_request", 'asOfDate must be a "YYYY-MM-DD" date', undefined, [
                { index: null, field: "asOfDate", issue: "must be YYYY-MM-DD" },
            ]);
        }

        const result = Object.fromEntries(requested.map((id) => [id, 0]));
        for (let i = 0; i < requested.length; i += BATCH_SIZE) {
            const batch = requested.slice(i, i + BATCH_SIZE);

            let response;
            try {
                response = await callService(`${baseUrl}/api/interactions/complaint-counts`, {
                    method: "POST",
                    body: buildRequest(batch, asOfDate),
                });
            } catch (cause) {
                logger.error("Complaint counts request failed", {
                    mode: "api",
                    kind: "unavailable",
                    clientIdCount: batch.length, // how many clients were asked about, never which
                    ...describeCause(cause),
                });
                throw new ComplaintSourceError("unavailable", "The complaint counts request failed", cause);
            }

            let known;
            try {
                known = parseCountsResponse(response && response.data);
            } catch (err) {
                if (err instanceof ComplaintSourceError) {
                    logger.error("Complaint counts response was not in the expected format", {
                        mode: "api",
                        kind: err.kind,
                        problems: err.details,
                    });
                }
                throw err;
            }

            // Only the clients this batch asked about; anything else in the response is ignored.
            for (const clientId of batch) if (known.has(clientId)) result[clientId] = known.get(clientId);
        }
        return result;
    };
}

module.exports = { createApiSource, parseCountsResponse, buildRequest, REQUIRED_SETTINGS, BATCH_SIZE };
