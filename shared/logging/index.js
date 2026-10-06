"use strict";
/**
 * JSON logger. One JSON object per line on stdout; ECS and Lambda
 * forward stdout to CloudWatch. requestId/userId are added automatically
 * from the request context. Sensitive keys are redacted.
 */
const { getContext } = require("../context");

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const SENSITIVE_KEY =
    /(pass(word)?|secret|token|authorization|cookie|api[-_]?key|nric|passport|id[-_]?number|date[-_]?of[-_]?birth|^dob$)/i;
const MAX_DEPTH = 6;
const CORE_KEYS = new Set([
    "timestamp",
    "level",
    "service",
    "requestId",
    "userId",
    "message",
]);

function serializeError(err) {
    return {
        name: err.name,
        message: err.message,
        ...(err.code !== undefined && { code: err.code }),
        ...(err.stack && { stack: err.stack }),
    };
}

/** Deep-copy a value, replacing sensitive keys with "[REDACTED]". */
function redact(value, depth = 0, seen = new WeakSet()) {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Error) return serializeError(value);
    if (value instanceof Date) return value.toISOString();
    if (seen.has(value)) return "[Circular]";
    if (depth >= MAX_DEPTH) return "[Truncated]";
    seen.add(value);
    if (Array.isArray(value))
        return value.map((v) => redact(v, depth + 1, seen));
    const out = {};
    for (const [key, v] of Object.entries(value)) {
        out[key] = SENSITIVE_KEY.test(key)
            ? "[REDACTED]"
            : redact(v, depth + 1, seen);
    }
    return out;
}

/**
 * createLogger({ service, level, fields, write })
 *  - fields: extra fields added to every line (e.g. { component: 'ingestion' })
 *  - write: output function, mainly for tests
 */
function createLogger(opts = {}) {
    const service =
        opts.service || process.env.SERVICE_NAME || "unknown-service";
    const levelName = (
        opts.level ||
        process.env.LOG_LEVEL ||
        "info"
    ).toLowerCase();
    const threshold = LEVELS[levelName] ?? LEVELS.info;
    const baseFields = opts.fields || {};
    const write = opts.write || ((line) => process.stdout.write(`${line}\n`));

    function log(level, message, extra) {
        if (LEVELS[level] > threshold) return;
        const ctx = getContext();
        const entry = {
            timestamp: new Date().toISOString(),
            level,
            service,
            ...(ctx.requestId && { requestId: ctx.requestId }),
            ...(ctx.userId && { userId: ctx.userId }),
            message: String(message),
        };
        const extras = {
            ...redact(baseFields),
            ...(extra instanceof Error
                ? { error: serializeError(extra) }
                : redact(extra || {})),
        };
        for (const [key, value] of Object.entries(extras)) {
            if (!CORE_KEYS.has(key)) entry[key] = value;
        }
        write(JSON.stringify(entry));
    }

    return {
        error: (message, extra) => log("error", message, extra),
        warn: (message, extra) => log("warn", message, extra),
        info: (message, extra) => log("info", message, extra),
        debug: (message, extra) => log("debug", message, extra),
        child: (fields) =>
            createLogger({
                ...opts,
                service,
                level: levelName,
                fields: { ...baseFields, ...fields },
            }),
    };
}

const logger = createLogger();

module.exports = { logger, createLogger, redact };
