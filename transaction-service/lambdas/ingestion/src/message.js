"use strict";

/**
 * Acts as a validator.
 * 
 * Parses and validates incoming SQS trigger messages for transaction ingestion.
 *
 * This module ensures that a message received from EventBridge (scheduled)
 * or the Admin API (manual) contains valid information before ingestion begins.
 * It only validates the SQS trigger message, NOT the CSV transaction data.
 *
 * Expected SQS message body:
 * {
 *   "triggeredBy": "EventDriven" | "Admin",
 *   "requestedBy": "<userId>" | null,
 *   "requestId": "<uuid>"
 * }
 *
 * Validation rules:
 * - triggeredBy must be "EventDriven" or "Admin".
 * - requestedBy must be a non-empty user ID for Admin triggers,
 *   or null/absent for EventDriven triggers.
 * - requestId must be a valid UUID if provided. If missing, use the
 *   SQS messageId (or generate a UUID if unavailable).
 *
 * Valid messages are returned to handler.js for further processing.
 * Invalid messages throw InvalidMessageError, which handler.js logs
 * and rethrows so SQS can retry or eventually move them to the DLQ.
 *
 * Actual SFTP, CSV, S3 and database processing belongs in ingest.js.
 */

const { randomUUID } = require("node:crypto");
const { AppError } = require("@crm/shared/errors");

// Allowed values for the source of an ingestion trigger.
const TRIGGERED_BY = Object.freeze(["EventDriven", "Admin"]);

// Matches the standard UUID string format (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Custom error for invalid SQS trigger messages, extending the shared AppError.
 * Uses the standard VALIDATION_FAILED code and includes field-level details.
 * Details contain only field names and issues, never the rejected values,
 * so they can be logged without exposing the original message content.
 */
class InvalidMessageError extends AppError {
    constructor(message, details) {
        super("VALIDATION_FAILED", message, details);
        this.name = "InvalidMessageError";
    }
}

// Check that a value is a non-null object rather than an array.
function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Determine the requestId used to trace an ingestion request across logs.
 *
 * Use the supplied requestId if valid. Otherwise, if it is missing,
 * fall back to the SQS messageId, which stays the same across SQS retries.
 * Generate a UUID only if neither identifier is available.
 *
 * An explicitly provided but invalid requestId is rejected.
 */
function resolveRequestId(value, messageId, issues) {
    if (value === undefined || value === null) {
        return typeof messageId === "string" && UUID.test(messageId)
            ? messageId
            : randomUUID();
    }

    if (typeof value !== "string" || !UUID.test(value)) {
        issues.push({ field: "requestId", issue: "must be a valid UUID" });
        return undefined;
    }

    return value;
}

/**
 * Validate who initiated ingestion based on the trigger type.
 *
 * Admin: requires a non-empty user ID for audit tracking.
 * EventDriven: must have requestedBy set to null or omitted because
 * scheduled ingestion is not initiated by an individual admin.
 *
 * Invalid values are added to the issues array.
 */
function resolveRequestedBy(value, triggeredBy, issues) {
    if (value === undefined || value === null) {
        if (triggeredBy === "Admin") {
            issues.push({
                field: "requestedBy",
                issue: "is required when triggeredBy is Admin",
            });
        }
        return null;
    }

    if (typeof value !== "string") {
        issues.push({ field: "requestedBy", issue: "must be a string or null" });
        return undefined;
    }

    if (value.trim() === "") {
        issues.push({ field: "requestedBy", issue: "must not be empty" });
        return undefined;
    }

    if (triggeredBy === "EventDriven") {
        issues.push({
            field: "requestedBy",
            issue: "must be null when triggeredBy is EventDriven",
        });
        return undefined;
    }

    return value;
}

/**
 * Parse and validate a single SQS record from event.Records.
 *
 * Checks the JSON body and required fields before returning a clean,
 * validated message to handler.js.
 *
 * @returns {{ triggeredBy: 'EventDriven'|'Admin', requestedBy: string|null, requestId: string }}
 * @throws {InvalidMessageError} If the message is malformed or contains invalid fields.
 */
function parseMessage(record) {
    // Step A: Ensure the SQS record contains a message body as a string.
    if (!isPlainObject(record) || typeof record.body !== "string") {
        throw new InvalidMessageError("Invalid ingestion message", [
            { field: "body", issue: "must be a JSON string" },
        ]);
    }

    // Step B: Parse the JSON string into a JavaScript value.
    // Reject the message if the JSON syntax is invalid.
    let body;
    try {
        body = JSON.parse(record.body);
    } catch {
        throw new InvalidMessageError("Invalid ingestion message", [
            { field: "body", issue: "is not valid JSON" },
        ]);
    }

    // Step C: Ensure the parsed body is an object, not an array or null.
    if (!isPlainObject(body)) {
        throw new InvalidMessageError("Invalid ingestion message", [
            { field: "body", issue: "must be a JSON object" },
        ]);
    }

    // Step D: Validate the trigger type, requesting user and request ID.
    // Collect all field-level issues before rejecting the message.
    const issues = [];

    if (!TRIGGERED_BY.includes(body.triggeredBy)) {
        issues.push({
            field: "triggeredBy",
            issue: `must be one of ${TRIGGERED_BY.join(", ")}`,
        });
    }

    const requestedBy = resolveRequestedBy(
        body.requestedBy,
        body.triggeredBy,
        issues,
    );

    const requestId = resolveRequestId(body.requestId, record.messageId, issues);

    // Step E: Reject invalid messages or return validated fields to handler.js.
    if (issues.length > 0) {
        throw new InvalidMessageError("Invalid ingestion message", issues);
    }

    return { triggeredBy: body.triggeredBy, requestedBy, requestId };
}

// Export the validator, error type and allowed trigger values for reuse and testing.
module.exports = { parseMessage, InvalidMessageError, TRIGGERED_BY };
