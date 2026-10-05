"use strict";
/**
 * Idempotency-Key handling. Register on individual POST routes,
 * after authenticate():
 *
 *   app.post('/api/clients', idempotency(), createClientHandler);
 *
 * Needs this table in the service's own schema (add as a migration):
 *
 *   CREATE TABLE idempotency_key (
 *     key_value       text PRIMARY KEY,
 *     request_hash    text NOT NULL,
 *     status          text NOT NULL CHECK (status IN ('in_progress', 'completed')),
 *     response_status integer,
 *     response_body   jsonb,
 *     created_at      timestamptz NOT NULL DEFAULT now()
 *   );
 *
 * Note: this prevents the SAME request running twice. It does not replace
 * unique constraints, which stop two different requests creating the same record.
 */
const { createHash } = require("node:crypto");
const { getPool } = require("../db");
const { logger } = require("../logging");
const { AppError } = require("../errors");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

function table() {
    const schema = process.env.DB_SCHEMA;
    return schema && SCHEMA_NAME.test(schema)
        ? `${schema}.idempotency_key`
        : "idempotency_key";
}

function callerScope(req) {
    if (req.caller && req.caller.type === "service")
        return `svc:${req.caller.clientId}`;
    if (req.user) return `user:${req.user.userId}`;
    return "anonymous";
}

function hashRequest(req) {
    const payload = JSON.stringify({
        method: req.method,
        path: req.originalUrl || req.url,
        body: req.body ?? null,
    });
    return createHash("sha256").update(payload).digest("hex");
}

/**
 * idempotency({ required = true, getPool })
 * Keys are stored for 24 hours, scoped to the caller.
 */
function idempotency(options = {}) {
    const required = options.required ?? true;
    const poolProvider = options.getPool || getPool;

    return async (req, res, next) => {
        try {
            const key = req.headers["idempotency-key"];
            if (!key) {
                if (!required) return next();
                throw new AppError(
                    "VALIDATION_FAILED",
                    "The Idempotency-Key header is required",
                    [{ field: "Idempotency-Key", issue: "missing" }],
                );
            }
            if (!UUID.test(key)) {
                throw new AppError(
                    "VALIDATION_FAILED",
                    "The Idempotency-Key header must be a UUID",
                    [{ field: "Idempotency-Key", issue: "must be a UUID" }],
                );
            }

            const pool = await poolProvider();
            const t = table();
            const scopedKey = `${callerScope(req)}:${key.toLowerCase()}`;
            const requestHash = hashRequest(req);

            await pool.query(
                `DELETE FROM ${t} WHERE key_value = $1 AND created_at < now() - interval '24 hours'`,
                [scopedKey],
            );
            const inserted = await pool.query(
                `INSERT INTO ${t} (key_value, request_hash, status) VALUES ($1, $2, 'in_progress')
         ON CONFLICT (key_value) DO NOTHING RETURNING key_value`,
                [scopedKey, requestHash],
            );

            if (inserted.rowCount === 0) {
                const { rows } = await pool.query(
                    `SELECT request_hash, status, response_status, response_body FROM ${t} WHERE key_value = $1`,
                    [scopedKey],
                );
                const record = rows[0];
                if (!record || record.status !== "completed") {
                    throw new AppError(
                        "IDEMPOTENCY_CONFLICT",
                        "A request with this Idempotency-Key is still being processed",
                    );
                }
                if (record.request_hash !== requestHash) {
                    throw new AppError(
                        "IDEMPOTENCY_CONFLICT",
                        "This Idempotency-Key was already used for a different request",
                    );
                }
                res.setHeader("Idempotent-Replayed", "true");
                return res
                    .status(record.response_status)
                    .json(record.response_body);
            }

            // First time: let the handler run, then store its response.
            let capturedBody;
            const originalJson = res.json.bind(res);
            res.json = (body) => {
                capturedBody = body;
                return originalJson(body);
            };

            let settled = false;
            const settle = (finished) => {
                if (settled) return;
                settled = true;
                const keep =
                    finished &&
                    res.statusCode < 500 &&
                    capturedBody !== undefined;
                const op = keep
                    ? pool.query(
                          `UPDATE ${t} SET status = 'completed', response_status = $2, response_body = $3 WHERE key_value = $1`,
                          [
                              scopedKey,
                              res.statusCode,
                              JSON.stringify(capturedBody),
                          ],
                      )
                    : pool.query(`DELETE FROM ${t} WHERE key_value = $1`, [
                          scopedKey,
                      ]); // allow a clean retry
                op.catch((err) =>
                    logger.error("Failed to record idempotency result", err),
                );
            };
            res.on("finish", () => settle(true));
            res.on("close", () => settle(res.writableFinished));
            return next();
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = { idempotency };
