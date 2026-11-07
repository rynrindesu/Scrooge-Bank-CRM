"use strict";
/**
 * @crm/shared: implementation of engineering standards,
 * used by every service and Lambda. Import from here or a sub-path:
 *   const { cors, authenticate } = require('@crm/shared');
 *   const { withTransaction } = require('@crm/shared/db');
 *
 * Modules are loaded on first use, so a Lambda that only needs logging
 * doesn't load the Postgres or JWT libraries.
 */
const modules = {
    context: "./context",
    config: "./config",
    logging: "./logging",
    tracing: "./tracing",
    errors: "./errors",
    db: "./db",
    audit: "./audit",
    cors: "./cors",
    auth: "./auth",
    health: "./health",
    idempotency: "./idempotency",
    httpClient: "./http-client",
    countries: "./countries",
    server: "./server",
};

const exportsMap = {
    // context
    runWithContext: "context",
    getContext: "context",
    setContextValue: "context",
    // config
    getConfig: "config",
    getSecret: "config",
    requireEnv: "config",
    isRunningInAws: "config",
    // logging
    logger: "logging",
    createLogger: "logging",
    redact: "logging",
    // tracing
    requestId: "tracing",
    // errors
    AppError: "errors",
    ErrorCodes: "errors",
    toErrorBody: "errors",
    normalizeError: "errors",
    errorHandler: "errors",
    notFoundHandler: "errors",
    asyncHandler: "errors",
    // db
    getPool: "db",
    query: "db",
    withTransaction: "db",
    isUniqueViolation: "db",
    closePool: "db",
    // audit
    writeAudit: "audit",
    auditChanges: "audit",
    listAuditLogs: "audit",
    // cors
    cors: "cors",
    // auth
    authenticate: "auth",
    requireRole: "auth",
    requireService: "auth",
    remoteUserStatusCheck: "auth",
    verifyToken: "auth",
    // health
    health: "health",
    // idempotency
    idempotency: "idempotency",
    // http-client
    callService: "httpClient",
    getServiceToken: "httpClient",
    // countries
    COUNTRIES: "countries",
    findCountry: "countries",
    toCountryName: "countries",
    // server
    createServer: "server",
};

for (const [name, mod] of Object.entries(exportsMap)) {
    Object.defineProperty(module.exports, name, {
        enumerable: true,
        get: () => require(modules[mod])[name],
    });
}
