"use strict";

/**
 * Stub complaint counts (COMPLAINT_SOURCE=stub).
 *
 * Until interaction-service exists, counts come from a JSON fixture:
 *   [{ "clientId": "<uuid>", "complaintCount": 2 }, ...]
 *
 * The file path comes from COMPLAINTS_FIXTURE_PATH, or defaults to fixtures/complaint-counts.json,
 * which has synthetic counts for the mock bank's 20 clients (dormant 2, declining 1, failing 1,
 * active 0). The counts are made up: they let the Lambda run end to end, nothing more.
 * The fixture has no dates, so the stub ignores asOfDate.
 */

const fs = require("node:fs");
const path = require("node:path");
const { ComplaintSourceError } = require("../errors");
const { logger: defaultLogger } = require("../logger");
const { normaliseClientIds } = require("./validate");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REPORTED_PROBLEMS = 20;
const DEFAULT_FIXTURE_PATH = path.resolve(__dirname, "../../fixtures/complaint-counts.json");

/** Check the fixture and return Map clientId -> count. Rejects the whole file on any bad entry. */
function parseComplaintFixture(json) {
    const problems = [];
    const report = (index, field, issue) => {
        if (problems.length < MAX_REPORTED_PROBLEMS) problems.push({ index, field, issue });
    };
    const fail = () => {
        throw new ComplaintSourceError("config", "The complaint counts fixture is malformed", undefined, problems);
    };

    if (!Array.isArray(json)) {
        report(null, "(file)", "must be a list of { clientId, complaintCount }");
        fail();
    }

    const counts = new Map();
    json.forEach((entry, index) => {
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

function loadFixture(fixturePath, readFile, logger) {
    let text;
    try {
        text = readFile(fixturePath, "utf8");
    } catch (cause) {
        logger.error("Complaint counts fixture could not be read", { fixturePath, causeCode: cause && cause.code });
        throw new ComplaintSourceError("config", "The complaint counts fixture could not be read", cause);
    }

    let json;
    try {
        json = JSON.parse(text);
    } catch (cause) {
        logger.error("Complaint counts fixture is not valid JSON", { fixturePath });
        throw new ComplaintSourceError("config", "The complaint counts fixture is not valid JSON", cause);
    }

    try {
        return parseComplaintFixture(json);
    } catch (err) {
        if (err instanceof ComplaintSourceError) {
            logger.error("Complaint counts fixture is malformed", { fixturePath, problems: err.details });
        }
        throw err;
    }
}

/** getComplaintCounts() backed by the fixture, which is loaded once, here. */
function createStubSource({
    fixturePath = process.env.COMPLAINTS_FIXTURE_PATH || DEFAULT_FIXTURE_PATH,
    readFile = fs.readFileSync,
    logger = defaultLogger,
} = {}) {
    const counts = loadFixture(path.resolve(fixturePath), readFile, logger);

    return async function getComplaintCounts(clientIds) {
        const result = {};
        for (const clientId of normaliseClientIds(clientIds)) result[clientId] = counts.get(clientId) || 0;
        return result;
    };
}

module.exports = { createStubSource, parseComplaintFixture, DEFAULT_FIXTURE_PATH };
