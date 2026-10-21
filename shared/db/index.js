"use strict";
/**
 * Postgres access. One pool per process, credentials from the
 * service's DB secret, search_path set to the service's schema, and
 * 20s connection attempts within a 40s acquisition budget so an Aurora
 * resume (~15s) or failover (~30s) can be survived
 * without a restart (STD-DB-08).
 *
 * Secret JSON shape: { "username": "...", "password": "..." }
 */
const fs = require("node:fs");
const { Pool } = require("pg");
const { getConfig, getSecret } = require("../config");
const { logger } = require("../logging");
const { AppError } = require("../errors");

const RETRY_WINDOW_MS = 40 * 1000;
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;
const TRANSIENT_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENOTFOUND",
    "EAI_AGAIN",
    "57P01", // admin_shutdown
    "57P02", // crash_shutdown
    "57P03", // cannot_connect_now
    "53300", // too_many_connections; acquisition can recover when capacity frees
    "08000",
    "08001",
    "08003",
    "08006", // connection exceptions
]);

let poolPromise;

function validSchema(schema) {
    if (schema === undefined || schema === "") return undefined;
    if (!SCHEMA_NAME.test(schema))
        throw new Error(`Invalid DB_SCHEMA: ${schema}`);
    return schema;
}

function buildSsl(cfg) {
    if (!cfg.ssl) return undefined;
    if (cfg.sslCaPath)
        return {
            ca: fs.readFileSync(cfg.sslCaPath, "utf8"),
            rejectUnauthorized: true,
        };
    logger.warn(
        "DB_SSL is on but DB_SSL_CA is not set; the server certificate will not be verified",
    );
    return { rejectUnauthorized: false };
}

async function createPool() {
    const cfg = getConfig().db;
    if (!cfg.host) throw new Error("DB_HOST is not set");
    if (!cfg.secretArn) throw new Error("DB_SECRET_ARN is not set");
    const schema = validSchema(cfg.schema);
    const creds = await getSecret(cfg.secretArn);
    if (!creds || !creds.username || !creds.password) {
        throw new Error('DB secret must contain "username" and "password"');
    }

    const pool = new Pool({
        host: cfg.host,
        port: cfg.port,
        database: cfg.name,
        user: creds.username,
        password: creds.password,
        max: cfg.poolMax,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 20000,
        ssl: buildSsl(cfg),
        ...(schema && { options: `-c search_path=${schema}` }),
    });
    pool.on("error", (err) => logger.error("Idle database client error", err));
    return pool;
}

/** The shared pool (created on first use). */
function getPool() {
    if (!poolPromise) {
        poolPromise = createPool().catch((err) => {
            poolPromise = undefined; // allow a retry on the next call
            throw err;
        });
    }
    return poolPromise;
}

function isTransient(err) {
    return Boolean(
        err &&
        (TRANSIENT_CODES.has(err.code) ||
            /timeout|terminat|connect/i.test(err.message || "")),
    );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function acquisitionTimeout() {
    return Object.assign(new Error("Database connection acquisition timed out"), { code: "ETIMEDOUT" });
}

function unavailable(cause) {
    const error = new AppError("DEPENDENCY_UNAVAILABLE");
    error.cause = cause;
    return error;
}

// pg has a per-attempt timeout, but a final attempt can outlive the retry budget.
// Dispose of a client delivered after the caller has stopped waiting.
function connectBefore(pool, deadline, now) {
    return new Promise((resolve, reject) => {
        let finished = false;
        const timer = setTimeout(() => {
            finished = true;
            reject(acquisitionTimeout());
        // Round up: truncating a fractional millisecond can expire before the
        // deadline and incorrectly start one more acquisition attempt.
        }, Math.max(0, Math.ceil(deadline - now())));
        Promise.resolve().then(() => pool.connect()).then(client => {
            clearTimeout(timer);
            if (finished || now() >= deadline) {
                client.release(true);
                if (!finished) reject(acquisitionTimeout());
            } else {
                finished = true;
                resolve(client);
            }
        }, err => {
            clearTimeout(timer);
            if (!finished) { finished = true; reject(err); }
        });
    });
}

/** Retry only connection acquisition; never replay SQL or transaction callbacks. */
async function connectWithRetry(pool, { timeoutMs = RETRY_WINDOW_MS, now = () => performance.now(), wait = sleep } = {}) {
    const deadline = now() + timeoutMs;
    for (let attempt = 0; ; attempt += 1) {
        if (now() >= deadline) throw unavailable(acquisitionTimeout());
        try {
            return await connectBefore(pool, deadline, now);
        } catch (err) {
            if (!isTransient(err)) throw err;
            const remaining = deadline - now();
            if (remaining <= 0) throw unavailable(err);
            const delay = Math.min(remaining,
                Math.min(200 * 2 ** attempt, 5000) +
                Math.floor(Math.random() * 100));
            logger.warn("Database connection failed, retrying", {
                attempt: attempt + 1,
                delayMs: delay,
                code: err.code,
            });
            await wait(delay);
        }
    }
}

/**
 * Run a single query outside a transaction (e.g. simple reads).
 * Only acquiring the connection is retried, never the query itself.
 */
async function query(text, params) {
    const pool = await getPool();
    const client = await connectWithRetry(pool);
    try {
        return await client.query(text, params);
    } finally {
        client.release();
    }
}

/**
 * Run fn(tx) inside BEGIN/COMMIT; roll back if it throws.
 * Pass tx to writeAudit() so the audit entry commits with the change (STD-AUDIT-01).
 *
 *   await withTransaction(async (tx) => {
 *     await tx.query('UPDATE client SET email = $1 WHERE client_id = $2', [email, id]);
 *     await writeAudit(tx, { ... });
 *   });
 */
async function withTransaction(fn) {
    const pool = await getPool();
    const client = await connectWithRetry(pool);
    let broken = false;
    try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
    } catch (err) {
        try {
            await client.query("ROLLBACK");
        } catch {
            broken = true; // connection is unusable; destroy it instead of returning it to the pool
        }
        throw err;
    } finally {
        client.release(broken);
    }
}

/** True if a Postgres error is a unique-constraint violation (map to DUPLICATE). */
function isUniqueViolation(err) {
    return Boolean(err && err.code === "23505");
}

/** Close the pool (tests, graceful shutdown). */
async function closePool() {
    if (!poolPromise) return;
    const pool = await poolPromise.catch(() => undefined);
    poolPromise = undefined;
    if (pool) await pool.end();
}

module.exports = {
    getPool,
    query,
    withTransaction,
    connectWithRetry,
    isUniqueViolation,
    closePool,
};
