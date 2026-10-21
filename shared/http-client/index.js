"use strict";
/**
 * Service-to-service calls. Adds a cached Cognito service token,
 * forwards X-Request-Id, applies a 5 s timeout, and retries only requests
 * that are safe to repeat (GET/HEAD, or anything with an Idempotency-Key).
 *
 * Service client secret JSON shape: { "clientId": "...", "clientSecret": "..." }
 */
const { getConfig, getSecret } = require("../config");
const { getContext } = require("../context");
const { logger } = require("../logging");
const { AppError, ERROR_STATUS } = require("../errors");
const { setTimeout: sleep } = require("node:timers/promises");

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const CONNECTION_ERRORS = new Set([
    "ECONNREFUSED", "ECONNRESET", "EPIPE", "ENOTFOUND", "EAI_AGAIN",
    "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
]);
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;

let tokenCache = null;
let tokenPromise = null;

async function fetchWithTimeout(url, init, timeoutMs, fetchImpl, overallSignal) {
    const attemptSignal = AbortSignal.timeout(timeoutMs);
    const signal = overallSignal ? AbortSignal.any([attemptSignal, overallSignal]) : attemptSignal;
    return fetchImpl(url, { ...init, signal });
}

async function fetchServiceToken(fetchImpl) {
    const cfg = getConfig().cognito;
    const { clientId, clientSecret } =
        (await getSecret(cfg.serviceSecretArn)) || {};
    if (!clientId || !clientSecret)
        throw new Error(
            'Service client secret must contain "clientId" and "clientSecret"',
        );

    const body = new URLSearchParams({ grant_type: "client_credentials" });
    if (cfg.serviceScope) body.set("scope", cfg.serviceScope);

    let res;
    try {
        res = await fetchWithTimeout(
            cfg.tokenUrl,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
                },
                body,
            },
            5000,
            fetchImpl,
        );
    } catch (err) {
        logger.error("Service token request failed", err);
        throw new AppError(
            "DEPENDENCY_UNAVAILABLE",
            "Could not obtain a service token",
        );
    }
    if (!res.ok) {
        logger.error("Service token request rejected", { status: res.status });
        throw new AppError(
            "DEPENDENCY_UNAVAILABLE",
            "Could not obtain a service token",
        );
    }
    const json = await res.json();
    tokenCache = {
        token: json.access_token,
        expiresAt: Date.now() + Number(json.expires_in || 3600) * 1000,
    };
    return tokenCache.token;
}

/** A valid service token, reused until shortly before it expires (STD-S2S-02). */
async function getServiceToken(fetchImpl = globalThis.fetch) {
    if (
        tokenCache &&
        tokenCache.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()
    )
        return tokenCache.token;
    if (!tokenPromise) {
        tokenPromise = fetchServiceToken(fetchImpl).finally(() => {
            tokenPromise = null;
        });
    }
    return tokenPromise;
}

function clearServiceToken() {
    tokenCache = null;
}

async function parseBody(res) {
    const text = await res.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/** Turn an upstream 4xx into an AppError the caller can rethrow. */
function upstreamError(status, data) {
    const code = data && data.error && data.error.code;
    if (status === 401 || status === 403) {
        // Our service token was rejected: a configuration problem, not the end user's fault.
        logger.error("Service call was not authorised by the dependency", {
            status,
            code,
        });
        return new AppError("INTERNAL_ERROR");
    }
    if (code && ERROR_STATUS[code])
        return new AppError(code, data.error.message, data.error.details);
    if (status === 404) return new AppError("NOT_FOUND");
    if (status === 409) return new AppError("INVALID_STATE");
    if (status >= 400 && status < 500) return new AppError("VALIDATION_FAILED");
    return new AppError("INTERNAL_ERROR");
}

function safeUrl(url) {
    try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
    } catch {
        return "invalid-url";
    }
}

/**
 * callService(url, { method, body, headers, idempotencyKey, timeoutMs, retries, auth, fetchImpl,
 *                    totalTimeoutMs, retryConnectionErrorsOnly })
 * Returns { status, data, headers } for 2xx/3xx. Throws AppError otherwise:
 *  - upstream error codes are passed through (e.g. DUPLICATE from client-service)
 *  - unreachable after retries → DEPENDENCY_UNAVAILABLE
 */
async function callService(url, options = {}) {
    if (options.totalTimeoutMs === undefined) return callServiceAttempts(url, options);
    // Optional end-to-end budget includes token acquisition, retry delay and body reads.
    // Race even a stalled token/body implementation; abort fetches and prevent later sends.
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new AppError("DEPENDENCY_UNAVAILABLE"));
        }, options.totalTimeoutMs);
    });
    try {
        return await Promise.race([callServiceAttempts(url, options, controller.signal), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function callServiceAttempts(url, options, overallSignal) {
    const {
        method = "GET",
        body,
        headers = {},
        idempotencyKey,
        timeoutMs = 5000,
        retries = 3,
        retryConnectionErrorsOnly = false,
        auth = true,
        fetchImpl = globalThis.fetch,
    } = options;

    const upperMethod = method.toUpperCase();
    if (auth) {
        const cfg = getConfig().cognito;
        if (!cfg.tokenUrl || !cfg.serviceSecretArn) {
            throw new Error(
                "COGNITO_TOKEN_URL and SERVICE_CLIENT_SECRET_ARN must be set for service-to-service calls",
            );
        }
    }

    const canRetry =
        upperMethod === "GET" ||
        upperMethod === "HEAD" ||
        Boolean(idempotencyKey);
    const maxAttempts = canRetry ? retries + 1 : 1;
    let refreshedToken = false;
    let lastError;
    let attempts = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
            overallSignal?.throwIfAborted();
            if (attempt > 0) await sleep(200 * 2 ** (attempt - 1), undefined, { signal: overallSignal });
            const send = async () => {
                const h = { Accept: "application/json", ...headers };
                const { requestId } = getContext();
                if (requestId) h["X-Request-Id"] = requestId;
                if (idempotencyKey) h["Idempotency-Key"] = idempotencyKey;
                if (auth)
                    h.Authorization = `Bearer ${await getServiceToken(fetchImpl)}`;
                overallSignal?.throwIfAborted();
                attempts++;
                let payload;
                if (body !== undefined) {
                    h["Content-Type"] = "application/json";
                    payload = JSON.stringify(body);
                }
                return fetchWithTimeout(
                    url,
                    { method: upperMethod, headers: h, body: payload },
                    timeoutMs,
                    fetchImpl,
                    overallSignal,
                );
            };

            let res = await send();
            if (res.status === 401 && auth && !refreshedToken && !retryConnectionErrorsOnly) {
                // Token may have expired or been rotated: refresh once. The request was
                // rejected before processing, so resending is safe for any method.
                refreshedToken = true;
                clearServiceToken();
                res = await send();
            }
            if (RETRYABLE_STATUS.has(res.status) && !retryConnectionErrorsOnly) {
                lastError = new Error(`Upstream responded ${res.status}`);
                continue;
            }
            const data = await parseBody(res);
            if (res.status < 400)
                return { status: res.status, data, headers: res.headers };
            if (res.status >= 500) {
                lastError = new Error(`Upstream responded ${res.status}`);
                break; // a plain 500 is a bug upstream, not a blip; don't retry
            }
            throw upstreamError(res.status, data);
        } catch (err) {
            if (err instanceof AppError) throw err;
            if (overallSignal?.aborted) throw new AppError("DEPENDENCY_UNAVAILABLE");
            lastError = err; // network error or timeout: retry if allowed
            if (retryConnectionErrorsOnly && !CONNECTION_ERRORS.has(err.cause?.code || err.code)) break;
        }
    }

    logger.warn("Dependency call failed", {
        url: safeUrl(url),
        method: upperMethod,
        attempts,
        reason: lastError ? lastError.message : "unknown",
    });
    throw new AppError("DEPENDENCY_UNAVAILABLE");
}

module.exports = { callService, getServiceToken, clearServiceToken };
