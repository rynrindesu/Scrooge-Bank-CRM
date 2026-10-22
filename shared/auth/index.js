"use strict";
/**
 * Authentication & authorisation. Register after cors():
 *
 *   app.use(cors());
 *   app.use(authenticate({ checkActive, serviceRoutes: [{ method: 'POST', path: '/api/clients' }] }));
 *   app.post('/api/users', requireRole('Admin'), handler);
 *
 * - Verifies Cognito ACCESS tokens (signature, expiry, issuer, app client, token_use).
 * - Rejects disabled users via checkActive.
 * - Sets req.user = { userId, role, isRootAdmin, username } from the token only.
 * - Accepts service tokens only on the routes listed in serviceRoutes (STD-AUTH-09).
 *
 * Convention: a user's userId IS their Cognito "sub". Roles come from Cognito
 * groups: "Admin", "Agent", and "RootAdmin" (who is also an Admin).
 */
const { getConfig, isRunningInAws } = require("../config");
const { setContextValue } = require("../context");
const { logger } = require("../logging");
const { AppError } = require("../errors");

const ACTIVE_CACHE_SECONDS = 30;

function createVerifier(cfg) {
    const { CognitoJwtVerifier } = require("aws-jwt-verify");
    const clientIds = [...cfg.clientIds, ...cfg.serviceClientIds];
    if (!cfg.userPoolId) throw new Error("COGNITO_USER_POOL_ID is not set");
    if (clientIds.length === 0) throw new Error("COGNITO_CLIENT_ID is not set");
    return CognitoJwtVerifier.create({
        userPoolId: cfg.userPoolId,
        tokenUse: "access",
        clientId: clientIds,
    });
}

function extractBearer(header) {
    if (typeof header !== "string") return null;
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    return match ? match[1] : null;
}

function compileRoute(route) {
    if (route instanceof RegExp)
        return { matches: (req) => route.test(req.path) };
    const method = (route.method || "*").toUpperCase();
    const pattern = new RegExp(
        `^${route.path
            .split("/")
            .map((seg) =>
                seg.startsWith(":")
                    ? "[^/]+"
                    : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            )
            .join("/")}/?$`,
    );
    return {
        matches: (req) =>
            (method === "*" || req.method === method) && pattern.test(req.path),
    };
}

function toCaller(payload, serviceClientIds) {
    if (serviceClientIds.has(payload.client_id)) {
        return {
            type: "service",
            clientId: payload.client_id,
            scopes: (payload.scope || "").split(" ").filter(Boolean),
        };
    }
    const groups = payload["cognito:groups"] || [];
    const isRootAdmin = groups.includes("RootAdmin");
    let role = null;
    if (isRootAdmin || groups.includes("Admin")) role = "Admin";
    else if (groups.includes("Agent")) role = "Agent";
    return {
        type: "user",
        userId: payload.sub,
        username: payload.username,
        role,
        isRootAdmin,
    };
}

/** Wrap a status check with a short cache so it isn't called on every request. */
function cached(check, ttlSeconds) {
    const cache = new Map();
    return async (userId, ctx) => {
        const key = `${userId}:${ctx?.payload?.iat ?? ""}:${ctx?.payload?.auth_time ?? ""}`;
        const hit = cache.get(key);
        if (hit && hit.expiresAt > Date.now()) return hit.active;
        const active = Boolean(await check(userId, ctx));
        cache.set(key, {
            active,
            expiresAt: Date.now() + ttlSeconds * 1000,
        });
        return active;
    };
}

/**
 * Default status check for services other than user-service: asks user-service
 * GET /api/users/{userId} with a service token (user-service must list that
 * route in its serviceRoutes) and checks status === 'Active'.
 */
function remoteUserStatusCheck({ baseUrl } = {}) {
    const url = baseUrl || getConfig().userServiceUrl;
    if (!url)
        throw new Error(
            "USER_SERVICE_URL is not set (needed to check whether users are Active)",
        );
    const { callService } = require("../http-client");
    return async (userId, ctx) => {
        try {
            const { data } = await callService(
                `${url.replace(/\/+$/, "")}/api/users/${encodeURIComponent(userId)}`,
                // Aurora wake-up, at most one connection-error retry and one service-token
                // refresh after a 401 share the same 50 s budget. Other HTTP errors are not retried.
                { timeoutMs: 50000, totalTimeoutMs: 50000, retries: 1, retryConnectionErrorsOnly: true },
            );
            const cutoff = Number(data?.tokensValidAfter || 0);
            const issuedAt = ctx?.payload?.iat;
            return Boolean(data && data.status === "Active" && !data.authSyncPending &&
                Number.isInteger(issuedAt) && issuedAt > cutoff &&
                (!(Number(data.credentialsValidAfter || 0) > 0) ||
                    (Number.isInteger(ctx?.payload?.auth_time) && ctx.payload.auth_time > Number(data.credentialsValidAfter))));
        } catch (err) {
            if (err instanceof AppError && err.code === "NOT_FOUND")
                return false;
            throw err;
        }
    };
}

function resolveActiveCheck(options) {
    const ttl = options.activeCacheSeconds ?? ACTIVE_CACHE_SECONDS;
    if (typeof options.checkActive === "function")
        return cached(options.checkActive, ttl);
    if (process.env.AUTH_SKIP_ACTIVE_CHECK === "true") {
        if (isRunningInAws())
            throw new Error(
                "AUTH_SKIP_ACTIVE_CHECK is for local development only",
            );
        logger.warn(
            "AUTH_SKIP_ACTIVE_CHECK=true: disabled users are NOT being rejected (local development only)",
        );
        return async () => true;
    }
    return cached(remoteUserStatusCheck(), ttl);
}

/** Verify a token outside Express (e.g. tests, scripts). Throws AppError UNAUTHENTICATED. */
async function verifyToken(token, verifier) {
    try {
        return await verifier.verify(token);
    } catch {
        throw new AppError("UNAUTHENTICATED", "Invalid or expired token");
    }
}

/**
 * authenticate(options)
 *  - checkActive(userId): Promise<boolean>   required unless USER_SERVICE_URL is set
 *  - serviceRoutes: [{ method, path }]       routes that accept service tokens (':param' allowed)
 *  - publicPaths: ['/health']                routes that skip auth entirely
 *  - verifier, serviceClientIds              overrides, mainly for tests
 */
function authenticate(options = {}) {
    const cfg = getConfig().cognito;
    const verifier = options.verifier || createVerifier(cfg);
    const serviceClientIds = new Set(
        options.serviceClientIds || cfg.serviceClientIds,
    );
    const publicPaths = new Set(options.publicPaths || ["/health"]);
    const serviceRoutes = (options.serviceRoutes || []).map(compileRoute);
    const checkActive = resolveActiveCheck(options);

    return async (req, res, next) => {
        try {
            if (publicPaths.has(req.path)) return next();

            const token = extractBearer(req.headers.authorization);
            if (!token)
                throw new AppError("UNAUTHENTICATED", "Missing bearer token");

            const payload = await verifyToken(token, verifier);
            const caller = toCaller(payload, serviceClientIds);

            if (caller.type === "service") {
                if (!serviceRoutes.some((r) => r.matches(req))) {
                    throw new AppError(
                        "FORBIDDEN",
                        "Service tokens are not accepted on this endpoint",
                    );
                }
                req.caller = caller;
                req.user = null;
                return next();
            }

            if (!caller.role)
                throw new AppError("FORBIDDEN", "Your account has no CRM role");
            if (!(await checkActive(caller.userId, { req, payload }))) {
                throw new AppError(
                    "UNAUTHENTICATED",
                    "Your account is disabled",
                );
            }

            req.caller = caller;
            req.user = {
                userId: caller.userId,
                role: caller.role,
                isRootAdmin: caller.isRootAdmin,
                username: caller.username,
            };
            setContextValue("userId", caller.userId);
            return next();
        } catch (err) {
            return next(err);
        }
    };
}

/** Allow only users with one of these roles (service tokens are rejected). */
function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user)
            return next(
                new AppError(
                    "FORBIDDEN",
                    "This endpoint requires a signed-in user",
                ),
            );
        if (!roles.includes(req.user.role))
            return next(new AppError("FORBIDDEN"));
        return next();
    };
}

/** Allow only service callers (for internal endpoints listed in serviceRoutes). */
function requireService() {
    return (req, res, next) => {
        if (!req.caller || req.caller.type !== "service") {
            return next(
                new AppError(
                    "FORBIDDEN",
                    "This endpoint is for internal service calls only",
                ),
            );
        }
        return next();
    };
}

module.exports = {
    authenticate,
    requireRole,
    requireService,
    remoteUserStatusCheck,
    verifyToken,
    extractBearer,
};
