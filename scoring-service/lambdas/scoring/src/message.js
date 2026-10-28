"use strict";

/**
 * Messages on crm-scoring-queue (IDT-74). Both triggers share the queue:
 *
 *   { "type": "run", "triggeredBy": "Scheduled" }
 *       the nightly EventBridge schedule
 *   { "type": "run", "triggeredBy": "Admin", "requestedBy": "<userId>", "clientId"?: "<uuid>" }
 *       an Admin recalculation (IDT-75), for every client or just clientId
 *   { "type": "page", "runId": "<uuid>", "page": <n> }
 *       one page of 100 clients; the Lambda queues these itself when a run starts
 *
 * An optional requestId (a UUID) carries the original request's id into the logs.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRIGGERS = ["Scheduled", "Admin"];

class InvalidMessageError extends Error {
    constructor(message, details) {
        super(message);
        this.name = "InvalidMessageError";
        this.details = details;
    }
}

const isUuid = (value) => typeof value === "string" && UUID.test(value);

/** The checked message from one SQS record. Field names only in errors, never values. */
function parseMessage(record) {
    let body;
    try {
        body = JSON.parse(record && record.body);
    } catch {
        throw new InvalidMessageError("Message body is not JSON", [{ field: "body", issue: "must be JSON" }]);
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
        throw new InvalidMessageError("Message body is not an object", [{ field: "body", issue: "must be an object" }]);
    }

    const problems = [];
    const requestId = body.requestId === undefined || body.requestId === null ? undefined : body.requestId;
    if (requestId !== undefined && !isUuid(requestId)) problems.push({ field: "requestId", issue: "must be a UUID" });

    if (body.type === "run") {
        if (!TRIGGERS.includes(body.triggeredBy)) problems.push({ field: "triggeredBy", issue: `must be ${TRIGGERS.join(" or ")}` });
        const requestedBy = body.requestedBy ?? null;
        const clientId = body.clientId ?? null;
        if (body.triggeredBy === "Admin" && !isUuid(requestedBy)) problems.push({ field: "requestedBy", issue: "must be the Admin's userId" });
        if (body.triggeredBy === "Scheduled" && requestedBy !== null) problems.push({ field: "requestedBy", issue: "is only for Admin runs" });
        if (clientId !== null && !isUuid(clientId)) problems.push({ field: "clientId", issue: "must be a UUID" });
        if (problems.length > 0) throw new InvalidMessageError("Invalid scoring run message", problems);
        return {
            type: "run",
            triggeredBy: body.triggeredBy,
            requestedBy: requestedBy && requestedBy.toLowerCase(),
            clientId: clientId && clientId.toLowerCase(),
            requestId,
        };
    }
    if (body.type === "page") {
        if (!isUuid(body.runId)) problems.push({ field: "runId", issue: "must be a UUID" });
        if (!Number.isInteger(body.page) || body.page < 1) problems.push({ field: "page", issue: "must be a whole number, 1 or more" });
        if (problems.length > 0) throw new InvalidMessageError("Invalid scoring page message", problems);
        return { type: "page", runId: body.runId.toLowerCase(), page: body.page, requestId };
    }
    throw new InvalidMessageError("Unknown scoring message type", [{ field: "type", issue: "must be run or page" }]);
}

module.exports = { parseMessage, InvalidMessageError };
