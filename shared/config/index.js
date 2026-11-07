"use strict";
/**
 * Configuration and secrets.
 *
 * Secrets are referenced by *_SECRET_ARN env vars.
 *  - In AWS: the value is a Secrets Manager ARN or name, fetched at runtime.
 *  - Locally: use "local:<ENV_VAR_NAME>", e.g. DB_SECRET_ARN=local:DB_SECRET_JSON,
 *    and put the secret's JSON in that env var. The calling code is identical.
 */

const SECRET_CACHE_TTL_MS = 5 * 60 * 1000;
const secretCache = new Map();
let secretsClient;
let cachedConfig;

function list(value) {
    return (value || "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
}

function int(value, fallback) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : fallback;
}

/** Read an env var, throwing a clear error if it is missing. */
function requireEnv(name) {
    const value = process.env[name];
    if (value === undefined || value === "") {
        throw new Error(`Required environment variable ${name} is not set`);
    }
    return value;
}

/** All configuration, read from environment variables. */
function getConfig() {
    if (cachedConfig) return cachedConfig;
    const env = process.env;
    cachedConfig = Object.freeze({
        serviceName: env.SERVICE_NAME || "unknown-service",
        port: int(env.PORT, 3000),
        listenProtocol: (env.LISTEN_PROTOCOL || "HTTP").toUpperCase(),
        region: env.AWS_REGION || "ap-southeast-1",
        logLevel: (env.LOG_LEVEL || "info").toLowerCase(),
        db: Object.freeze({
            host: env.DB_HOST,
            port: int(env.DB_PORT, 5432),
            name: env.DB_NAME || "postgres",
            schema: env.DB_SCHEMA,
            secretArn: env.DB_SECRET_ARN,
            ssl: env.DB_SSL === "true",
            sslCaPath: env.DB_SSL_CA,
            poolMax: int(env.DB_POOL_MAX, 10),
        }),
        cognito: Object.freeze({
            userPoolId: env.COGNITO_USER_POOL_ID,
            clientIds: list(env.COGNITO_CLIENT_ID),
            serviceClientIds: list(env.COGNITO_SERVICE_CLIENT_IDS),
            tokenUrl: env.COGNITO_TOKEN_URL,
            serviceScope: env.COGNITO_SERVICE_SCOPE,
            serviceSecretArn: env.SERVICE_CLIENT_SECRET_ARN,
        }),
        corsAllowedOrigins: list(env.CORS_ALLOWED_ORIGINS),
        userServiceUrl: env.USER_SERVICE_URL,
    });
    return cachedConfig;
}

/** For tests only: forget cached config and secrets. */
function resetConfigForTests() {
    cachedConfig = undefined;
    secretCache.clear();
}

function parseMaybeJson(raw) {
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

function getSecretsClient() {
    if (!secretsClient) {
        const {
            SecretsManagerClient,
        } = require("@aws-sdk/client-secrets-manager");
        secretsClient = new SecretsManagerClient({
            region: getConfig().region,
        });
    }
    return secretsClient;
}

/**
 * Fetch a secret (parsed as JSON when possible). Cached for 5 minutes so
 * rotated passwords are picked up without a restart.
 */
async function getSecret(ref) {
    if (!ref)
        throw new Error(
            "getSecret: a secret reference (*_SECRET_ARN) is required",
        );

    const hit = secretCache.get(ref);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    let raw;
    if (ref.startsWith("local:")) {
        const envName = ref.slice("local:".length);
        raw = process.env[envName];
        if (raw === undefined)
            throw new Error(`Local secret env var ${envName} is not set`);
    } else {
        const {
            GetSecretValueCommand,
        } = require("@aws-sdk/client-secrets-manager");
        const out = await getSecretsClient().send(
            new GetSecretValueCommand({ SecretId: ref }),
        );
        if (out.SecretString == null)
            throw new Error(`Secret ${ref} has no string value`);
        raw = out.SecretString;
    }

    const value = parseMaybeJson(raw);
    secretCache.set(ref, {
        value,
        expiresAt: Date.now() + SECRET_CACHE_TTL_MS,
    });
    return value;
}

/** True when running inside ECS or Lambda (used to block local-only shortcuts). */
function isRunningInAws() {
    return Boolean(
        process.env.ECS_CONTAINER_METADATA_URI_V4 ||
        process.env.AWS_LAMBDA_FUNCTION_NAME,
    );
}

module.exports = {
    getConfig,
    getSecret,
    requireEnv,
    isRunningInAws,
    resetConfigForTests,
};
