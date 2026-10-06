"use strict";
/**
 * CORS. Register FIRST, before authenticate(), so browser preflight
 * requests are answered without a token.
 */
const { getConfig } = require("../config");

const DEFAULT_HEADERS = [
    "Authorization",
    "Content-Type",
    "Idempotency-Key",
    "X-Request-Id",
];
const DEFAULT_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

const normalize = (origin) => origin.trim().replace(/\/+$/, "").toLowerCase();

function appendVary(res, value) {
    const existing = res.getHeader("Vary");
    if (!existing) return res.setHeader("Vary", value);
    const parts = String(existing)
        .split(",")
        .map((p) => p.trim().toLowerCase());
    if (!parts.includes(value.toLowerCase()))
        res.setHeader("Vary", `${existing}, ${value}`);
}

/**
 * cors({ origins?, allowHeaders?, methods?, maxAgeSeconds? })
 * origins defaults to CORS_ALLOWED_ORIGINS (comma-separated). No wildcards.
 */
function cors(options = {}) {
    const allowed = new Set(
        (options.origins || getConfig().corsAllowedOrigins).map(normalize),
    );
    const allowHeaders = (options.allowHeaders || DEFAULT_HEADERS).join(", ");
    const methods = (options.methods || DEFAULT_METHODS).join(", ");
    const maxAge = String(options.maxAgeSeconds ?? 600);

    return (req, res, next) => {
        const origin = req.headers.origin;
        const isAllowed =
            typeof origin === "string" && allowed.has(normalize(origin));

        if (origin) appendVary(res, "Origin");
        if (isAllowed) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Access-Control-Expose-Headers", "X-Request-Id");
        }

        const isPreflight =
            req.method === "OPTIONS" &&
            Boolean(req.headers["access-control-request-method"]);
        if (!isPreflight) return next();

        if (isAllowed) {
            res.setHeader("Access-Control-Allow-Methods", methods);
            res.setHeader("Access-Control-Allow-Headers", allowHeaders);
            res.setHeader("Access-Control-Max-Age", maxAge);
        }
        // Unknown origins get no CORS headers, so the browser blocks them.
        res.statusCode = 200;
        res.setHeader("Content-Length", "0");
        return res.end();
    };
}

module.exports = { cors };
