"use strict";

/**
 * Settings shared by the signal sources (IDT-73).
 *
 * SIGNALS_SOURCE picks where active accounts and transaction signals come from:
 * - stub: local fixtures, so the Lambda runs end to end before client-service and
 *   transaction-service have these endpoints.
 * - api:  the owning services, through callService() with the scoring service token.
 *
 * Complaint counts keep their own COMPLAINT_SOURCE (src/complaints).
 */

const path = require("node:path");
const { SignalSourceError } = require("../errors");

const MODES = ["stub", "api"];
const TOKEN_SETTINGS = ["COGNITO_TOKEN_URL", "SERVICE_CLIENT_SECRET_ARN"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The configured mode, or a config error naming SIGNALS_SOURCE. */
function signalsMode(source, mode, logger) {
    const selected = typeof mode === "string" ? mode.trim().toLowerCase() : "";
    if (MODES.includes(selected)) return selected;
    logger.error("SIGNALS_SOURCE is missing or not recognised", { setting: "SIGNALS_SOURCE", allowed: MODES, isSet: selected !== "" });
    throw new SignalSourceError(source, "config", `SIGNALS_SOURCE must be set to ${MODES.join(" or ")}`, undefined, [
        { field: "SIGNALS_SOURCE", issue: selected === "" ? "is not set" : "is not a known source" },
    ]);
}

/**
 * Checks that the service URL and the service-token settings are present, and returns the URL
 * without a trailing slash. A misconfigured Lambda fails here, before any scoring starts.
 */
function serviceBaseUrl(source, env, urlSetting, logger) {
    const missing = [urlSetting, ...TOKEN_SETTINGS].filter((name) => String(env[name] || "").trim() === "");
    if (missing.length > 0) {
        logger.error("Signal source is not configured", { source, missingSettings: missing });
        throw new SignalSourceError(source, "config", `The ${source} service is not configured`, undefined,
            missing.map((name) => ({ field: name, issue: "is not set" })));
    }
    const baseUrl = env[urlSetting].trim().replace(/\/+$/, "");
    try {
        new URL(baseUrl); // eslint-disable-line no-new
    } catch (cause) {
        logger.error("Signal source is not configured", { source, invalidSetting: urlSetting });
        throw new SignalSourceError(source, "config", `The ${source} service URL is not valid`, cause, [
            { field: urlSetting, issue: "must be a URL" },
        ]);
    }
    return baseUrl;
}

/**
 * A fixture path as given, or relative to the Lambda's code folder (/var/task in AWS, where the
 * build puts the fixtures; the package folder locally).
 */
function fixturePath(value, fallback) {
    if (!value) return fallback;
    const root = process.env.LAMBDA_TASK_ROOT || path.resolve(__dirname, "../..");
    return path.resolve(root, value);
}

/** Only the error's name and code: other services' messages could contain client details. */
function describeCause(cause) {
    return { causeName: cause && cause.name, causeCode: cause && cause.code };
}

module.exports = { MODES, UUID, signalsMode, serviceBaseUrl, fixturePath, describeCause };
