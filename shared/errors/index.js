"use strict";
/**
 * Standard errors. Throw AppError anywhere; errorHandler() turns it
 * into { error: { code, message, details?, requestId } } with the right status.
 */
const { logger: defaultLogger } = require("../logging");

const ERROR_STATUS = Object.freeze({
    VALIDATION_FAILED: 400,
    UNAUTHENTICATED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    DUPLICATE: 409,
    INVALID_STATE: 409,
    IDEMPOTENCY_CONFLICT: 409,
    DEPENDENCY_UNAVAILABLE: 503,
    INTERNAL_ERROR: 500,
});

const DEFAULT_MESSAGES = Object.freeze({
    VALIDATION_FAILED: "The request is invalid",
    UNAUTHENTICATED: "Authentication is required",
    FORBIDDEN: "You do not have permission to do this",
    NOT_FOUND: "The requested resource was not found",
    DUPLICATE: "A record with these details already exists",
    INVALID_STATE: "This action is not allowed in the current state",
    IDEMPOTENCY_CONFLICT:
        "This request conflicts with an earlier request using the same Idempotency-Key",
    DEPENDENCY_UNAVAILABLE: "A required service is temporarily unavailable",
    INTERNAL_ERROR: "Something went wrong",
});

const ErrorCodes = Object.freeze(
    Object.fromEntries(Object.keys(ERROR_STATUS).map((c) => [c, c])),
);

class AppError extends Error {
    /**
     * @param {keyof ERROR_STATUS} code   one of ErrorCodes
     * @param {string} [message]          safe to show to an agent
     * @param {Array<{field: string, issue: string}>} [details]  for VALIDATION_FAILED
     */
    constructor(code, message, details) {
        if (!ERROR_STATUS[code]) throw new Error(`Unknown error code: ${code}`);
        super(message || DEFAULT_MESSAGES[code]);
        this.name = "AppError";
        this.code = code;
        this.status = ERROR_STATUS[code];
        if (details !== undefined) this.details = details;
    }
}

/** Build the standard error body. */
function toErrorBody(err, requestId) {
    return {
        error: {
            code: err.code,
            message: err.message,
            ...(err.details !== undefined && { details: err.details }),
            ...(requestId && { requestId }),
        },
    };
}

/** Convert anything thrown into an AppError, logging unexpected errors. */
function normalizeError(err, log = defaultLogger) {
    if (err instanceof AppError) return err;
    if (err && err.type === "entity.parse.failed")
        return new AppError(
            "VALIDATION_FAILED",
            "Request body is not valid JSON",
        );
    if (err && err.type === "entity.too.large")
        return new AppError("VALIDATION_FAILED", "Request body is too large");
    log.error(
        "Unhandled error",
        err instanceof Error ? err : { error: String(err) },
    );
    return new AppError("INTERNAL_ERROR"); // never leak internals (STD-ERR-03)
}

/** Express error middleware. Register last: app.use(errorHandler()). */
function errorHandler({ logger = defaultLogger } = {}) {
    // eslint-disable-next-line no-unused-vars
    return (err, req, res, next) => {
        if (res.headersSent) return next(err);
        const appErr = normalizeError(err, logger);
        if (appErr.status >= 500 && appErr.code !== "INTERNAL_ERROR") {
            logger.warn("Request failed", {
                code: appErr.code,
                message: appErr.message,
            });
        }
        res.status(appErr.status).json(toErrorBody(appErr, req.requestId));
    };
}

/** Express handler for unknown routes. Register after all routes, before errorHandler. */
function notFoundHandler() {
    return (req, res) => {
        res.status(404).json(
            toErrorBody(
                new AppError("NOT_FOUND", "Route not found"),
                req.requestId,
            ),
        );
    };
}

/** Wrap async route handlers for Express 4 so rejected promises reach errorHandler. */
function asyncHandler(fn) {
    return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

module.exports = {
    AppError,
    ErrorCodes,
    ERROR_STATUS,
    toErrorBody,
    normalizeError,
    errorHandler,
    notFoundHandler,
    asyncHandler,
};
