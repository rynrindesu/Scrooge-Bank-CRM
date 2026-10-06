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
    if (!entityId) throw new Error("writeAudit: entityId is required");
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

module.exports = { writeAudit, auditChanges, CRUD_ACTIONS };
