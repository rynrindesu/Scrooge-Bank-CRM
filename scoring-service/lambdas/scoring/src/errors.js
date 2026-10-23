"use strict";

/**
 * Errors for the crm-scoring Lambda.
 *
 * ComplaintSourceError: complaint counts could not be read.
 *
 * Error kinds:
 * - config:           COMPLAINT_SOURCE or the settings for the chosen source are missing or
 *                     invalid, or the stub fixture is missing or malformed.
 * - invalid_request:  getComplaintCounts() was called with bad arguments.
 * - unavailable:      interaction-service could not be reached.
 * - invalid_response: interaction-service answered in an unexpected format.
 *
 * `details` lists problems as { index, field, issue }, never client IDs or complaint text.
 */
class ComplaintSourceError extends Error {
    constructor(kind, message, cause, details) {
        super(message);
        this.name = "ComplaintSourceError";
        this.kind = kind;
        if (cause) this.cause = cause;
        if (details !== undefined) this.details = details;
    }
}

/**
 * SignalSourceError: active accounts or transaction signals could not be read (IDT-73).
 * Same kinds and `details` rules as ComplaintSourceError; `source` says which one failed
 * ("accounts" or "transactions").
 */
class SignalSourceError extends Error {
    constructor(source, kind, message, cause, details) {
        super(message);
        this.name = "SignalSourceError";
        this.source = source;
        this.kind = kind;
        if (cause) this.cause = cause;
        if (details !== undefined) this.details = details;
    }
}

module.exports = { ComplaintSourceError, SignalSourceError };
