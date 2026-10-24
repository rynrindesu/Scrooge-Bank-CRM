"use strict";
/**
 * Audit logging. Writes to the service's own audit_log table using
 * the transaction you pass in, so the entry commits or rolls back with the change.
 *
 * Table (created by infrastructure/sql/setup-schemas.sql, never by services):
 *   audit_log(log_id, crud_action, entity_id, attribute_name, before_value,
 *             after_value, agent_id, date_time)
 */

const CRUD_ACTIONS = new Set(["Create", "Read", "Update", "Delete"]);
const FORBIDDEN_ATTRIBUTE = /(pass(word)?|secret|token)/i;
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

function auditTable() {
    const schema = process.env.DB_SCHEMA;
    if (schema && SCHEMA_NAME.test(schema)) return `${schema}.audit_log`;
    return "audit_log";
}

function toText(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === "string") return value;
    if (value instanceof Date) return value.toISOString();
    return JSON.stringify(value);
}

function validate(entry) {
    if (!entry || typeof entry !== "object")
        throw new Error("writeAudit: entry is required");
    const { crudAction, entityId, attributeName, agentId } = entry;
    if (!CRUD_ACTIONS.has(crudAction)) {
        throw new Error(
            `writeAudit: crudAction must be one of ${[...CRUD_ACTIONS].join(", ")}`,
        );
    }
    // An exact-match read filter may explicitly target an empty text entity ID.
    if (!entityId && !(crudAction === "Read" && entityId === ""))
        throw new Error("writeAudit: entityId is required");
    if (!agentId)
        throw new Error(
            'writeAudit: agentId is required (userId, or e.g. "system:ingestion")',
        );
    if (crudAction === "Update" && !attributeName) {
        throw new Error("writeAudit: attributeName is required for Update");
    }
    if (crudAction !== "Update" && attributeName) {
        throw new Error("writeAudit: attributeName is only set for Update");
    }
    if (attributeName && FORBIDDEN_ATTRIBUTE.test(attributeName)) {
        throw new Error(
            `writeAudit: "${attributeName}" must never be audit-logged`,
        );
    }
}

/**
 * Write one audit entry.
 * @param {{ query: Function }} tx  transaction client from withTransaction(); for
 *   plain reads with no transaction, the pool from getPool() also works
 * @param {{ crudAction: 'Create'|'Read'|'Update'|'Delete', entityId: string,
 *   attributeName?: string, beforeValue?: any, afterValue?: any, agentId: string }} entry
 * @returns {Promise<string|undefined>} the new log_id
 */
async function writeAudit(tx, entry) {
    if (!tx || typeof tx.query !== "function") {
        throw new Error(
            "writeAudit: pass the transaction client from withTransaction()",
        );
    }
    validate(entry);
    const { rows } = await tx.query(
        `INSERT INTO ${auditTable()} (crud_action, entity_id, attribute_name, before_value, after_value, agent_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING log_id`,
        [
            entry.crudAction,
            String(entry.entityId),
            entry.attributeName || null,
            toText(entry.beforeValue),
            toText(entry.afterValue),
            String(entry.agentId),
        ],
    );
    return rows && rows[0] ? rows[0].log_id : undefined;
}

/**
 * Write one Update entry per changed field.
 *   await auditChanges(tx, { entityId: clientId, agentId, before, after,
 *                            fields: ['email', 'phoneNumber'] });
 * @returns {Promise<number>} number of entries written
 */
async function auditChanges(
    tx,
    { entityId, agentId, before = {}, after = {}, fields },
) {
    const names = fields || [
        ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ];
    let written = 0;
    for (const name of names) {
        const oldValue = toText(before[name]);
        const newValue = toText(after[name]);
        if (oldValue === newValue) continue;
        await writeAudit(tx, {
            crudAction: "Update",
            entityId,
            attributeName: name,
            beforeValue: oldValue,
            afterValue: newValue,
            agentId,
        });
        written += 1;
    }
    return written;
}

/**
 * Create an audit-log list handler. Mount after requireRole('Admin').
 * The default pool's search_path selects the current service's own schema.
 * An optional getPool provider follows the shared middleware testing convention.
 */
function listAuditLogs(options = {}) {
    // Load reader dependencies here so importing audit writers stays lightweight.
    const { asyncHandler } = require("../errors");
    const { parseAuditLogQuery } = require("./validation");
    const { buildAuditLogQueries } = require("./query");
    const poolProvider = options.getPool || require("../db").getPool;

    return asyncHandler(async (req, res) => {
        // Validate before entering database with methods to parse query and then build
        const filters = parseAuditLogQuery(req.query);
        const { list, count } = buildAuditLogQueries(filters);

        //execute the queries
        const pool = await poolProvider();

        const { rows } = await pool.query(list.text, list.values);
        const { rows: countRows } = await pool.query(count.text, count.values);

        //convert the database items into API items
        const items = rows.map(row => ({
            logId: row.log_id,
            crudAction: row.crud_action,
            entityId: row.entity_id,
            attributeName: row.attribute_name,
            beforeValue: row.before_value,
            afterValue: row.after_value,
            agentId: row.agent_id,
            dateTime: new Date(row.date_time).toISOString(),
        }));

        // Audit only after both reads succeed, and finish the INSERT before replying.
        // Record validated filters and the page's result count, never returned rows.
        await writeAudit(pool, {
            crudAction: "Read",
            agentId: req.user.userId,
            entityId: filters.entityId !== undefined ? filters.entityId : "audit_log",
            afterValue: {
                resource: "audit_log",
                filters,
                resultCount: items.length,
            },
        });

        // Send the built response
        return res.status(200).json({
            items,
            page: filters.page,
            pageSize: filters.pageSize,
            // Postgres COUNT(*) returns an int8, which pg normally exposes as a string.
            totalItems: Number(countRows[0].total_items),
        });
    });
}

module.exports = { writeAudit, auditChanges, CRUD_ACTIONS, listAuditLogs };
