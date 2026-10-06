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

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tokenCache = null;
let tokenPromise = null;

async function fetchWithTimeout(url, init, timeoutMs, fetchImpl) {
    return fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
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
 * callService(url, { method, body, headers, idempotencyKey, timeoutMs, retries, auth, fetchImpl })
 * Returns { status, data, headers } for 2xx/3xx. Throws AppError otherwise:
 *  - upstream error codes are passed through (e.g. DUPLICATE from client-service)
 *  - unreachable after retries → DEPENDENCY_UNAVAILABLE
 */
async function callService(url, options = {}) {
    const {
        method = "GET",
        body,
        headers = {},
        idempotencyKey,
        timeoutMs = 5000,
        retries = 3,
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

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (attempt > 0) await sleep(200 * 2 ** (attempt - 1)); // 200, 400, 800 ms
        try {
            const send = async () => {
                const h = { Accept: "application/json", ...headers };
                const { requestId } = getContext();
                if (requestId) h["X-Request-Id"] = requestId;
                if (idempotencyKey) h["Idempotency-Key"] = idempotencyKey;
                if (auth)
                    h.Authorization = `Bearer ${await getServiceToken(fetchImpl)}`;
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
                );
            };

            let res = await send();
            if (res.status === 401 && auth && !refreshedToken) {
                // Token may have expired or been rotated: refresh once. The request was
                // rejected before processing, so resending is safe for any method.
                refreshedToken = true;
                clearServiceToken();
                res = await send();
            }
            if (RETRYABLE_STATUS.has(res.status)) {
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
            lastError = err; // network error or timeout: retry if allowed
        }
    }

    logger.warn("Dependency call failed", {
        url: safeUrl(url),
        method: upperMethod,
        attempts: maxAttempts,
        reason: lastError ? lastError.message : "unknown",
    });
    throw new AppError("DEPENDENCY_UNAVAILABLE");
}

module.exports = { callService, getServiceToken, clearServiceToken };
