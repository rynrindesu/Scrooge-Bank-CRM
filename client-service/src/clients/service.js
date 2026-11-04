"use strict";

const { createHash } = require("node:crypto");
const shared = require("@crm/shared");
const { createDocumentStorage } = require("../documents/storage");
const { createDocumentRecord } = require("../documents/service");
const { checkClientUpdate } = require("./validation");
const { maskAuditValue } = require("./audit-mask");
const { getAccountBalances } = require("../accounts/balances");
const { isActiveAgent } = require("./agents");
const { invalid } = require("../validation/params");

const SUMMARY_COLUMNS = `
  client_id AS "clientId",
  full_name AS "fullName",
  assigned_agent_id AS "assignedAgentId",
  email,
  phone_number AS "phoneNumber",
  status,
  verification_status AS "verificationStatus",
  created_at AS "createdAt"
`;

const PROFILE_COLUMNS = `
  ${SUMMARY_COLUMNS},
  first_name AS "firstName",
  last_name AS "lastName",
  created_by AS "createdBy",
  onboarding_job_id AS "onboardingJobId",
  identity_type AS "identityType",
  identity_number AS "identityNumber",
  date_of_birth::text AS "dateOfBirth",
  gender,
  country_of_birth AS "countryOfBirth",
  nationality,
  address,
  city,
  state,
  country,
  postal_code AS "postalCode",
  employment_status AS "employmentStatus",
  occupation,
  employer_name AS "employerName",
  source_of_income AS "sourceOfIncome",
  annual_income_bracket AS "annualIncomeBracket",
  deactivation_reason AS "deactivationReason",
  updated_at AS "updatedAt"
`;

const ACCOUNT_COLUMNS = `account_id AS "accountId", client_id AS "clientId",
  account_type AS "type", currency, branch_id AS "branchId", status, opened_at AS "openedAt",
  initial_deposit::text AS "initialDeposit", closure_reason AS "closureReason"`;

const ROUTE = "POST /api/clients";
// Path 2 keys are scoped separately, so they can never replay a Path 1 result.
const ONBOARDING_ROUTE = "POST /api/clients (onboarding)";
const clientFields = {
    fullName: "full_name",
    firstName: "first_name",
    lastName: "last_name",
    identityType: "identity_type",
    identityNumber: "identity_number",
    dateOfBirth: "date_of_birth",
    gender: "gender",
    countryOfBirth: "country_of_birth",
    nationality: "nationality",
    email: "email",
    phoneNumber: "phone_number",
    address: "address",
    city: "city",
    state: "state",
    country: "country",
    postalCode: "postal_code",
    employmentStatus: "employment_status",
    occupation: "occupation",
    employerName: "employer_name",
    sourceOfIncome: "source_of_income",
    annualIncomeBracket: "annual_income_bracket",
};

// Creation and updates report an email/phone clash the same way.
function duplicateContactError(error) {
    if (
        shared.isUniqueViolation(error) &&
        ["client_email_unique", "client_phone_number_unique"].includes(
            error.constraint,
        )
    ) {
        return new shared.AppError(
            "DUPLICATE",
            "A client already uses this email address or phone number.",
        );
    }
    return error;
}

// shared helper to create client record
async function createClientRecord(
    tx,
    {
        input,
        agentId,
        assignedAgentId,
        verificationStatus,
        source,
        onboardingJobId = null,
        idempotencyKey,
    },
) {
    const values = Object.keys(clientFields).map((field) => input[field]);
    const columns = [
        ...Object.values(clientFields),
        "assigned_agent_id",
        "created_by",
        "verification_status",
        "onboarding_job_id",
    ];
    values.push(assignedAgentId, agentId, verificationStatus, onboardingJobId);
    const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
    let clientId;
    try {
        const { rows } = await tx.query(
            `INSERT INTO clients.client
      (${columns.join(", ")}, status)
      VALUES (${placeholders}, 'Active') RETURNING client_id`,
            values,
        );
        clientId = rows[0].client_id;
    } catch (error) {
        throw duplicateContactError(error);
    }
    // Keep identity/contact/income values out of the audit payload. Path 2 also
    // records the job and the idempotency key it was confirmed with (Feature 2 audit).
    await shared.writeAudit(tx, {
        crudAction: "Create",
        entityId: clientId,
        agentId,
        afterValue: onboardingJobId
            ? { source, onboardingJobId, idempotencyKey }
            : { source },
    });
    return clientId;
}

async function assignedClient(tx, clientId, agentId) {
    const { rows } = await tx.query(
        `SELECT status, verification_status FROM clients.client
    WHERE client_id=$1 AND assigned_agent_id=$2 FOR SHARE`,
        [clientId, agentId],
    );
    if (!rows[0]) throw new shared.AppError("NOT_FOUND", "Client not found");
    return rows[0];
}

function createClients(
    db = shared,
    storage = createDocumentStorage(),
    { callService = shared.callService } = {},
) {
    // One list query for both views: an Agent's own Active clients, or (no agentId)
    // every client for Admins, optionally filtered by status, assigned agent and a
    // name / client ID / email search. The list and COUNT(*) share the same filter.
    async function listClients({ actorId, agentId, assignedAgentId, status, search, page, pageSize }) {
        return db.withTransaction(async (tx) => {
            const offset = (page - 1) * pageSize;
            const params = [];
            const bind = (value) => {
                params.push(value);
                return `$${params.length}`;
            };
            const filters = [];
            if (agentId) {
                // Agent's own list: always restricted to their Active clients only.
                filters.push(`assigned_agent_id = ${bind(agentId)}`);
                filters.push("status = 'Active'");
            } else {
                if (status) filters.push(`status = ${bind(status)}`);
                if (assignedAgentId)
                    filters.push(`assigned_agent_id = ${bind(assignedAgentId)}`);
            }
            if (search) {
                // Escape LIKE wildcards so the search is a plain substring match.
                const pattern = bind(`%${search.replace(/[\\%_]/g, "\\$&")}%`);
                filters.push(
                    `(full_name ILIKE ${pattern} OR client_id::text ILIKE ${pattern} OR email ILIKE ${pattern})`,
                );
            }
            const where = filters.length
                ? `WHERE ${filters.join(" AND ")}`
                : "";
            const { rows } = await tx.query(
                `SELECT ${SUMMARY_COLUMNS},
         (SELECT COUNT(*)::integer FROM clients.account WHERE client_id = c.client_id) AS "accountCount"
         FROM clients.client c
         ${where}
         ORDER BY created_at DESC, client_id DESC
         LIMIT ${bind(pageSize)} OFFSET ${bind(offset)}
         FOR SHARE`,
                params,
            );

            const { rows: totals } = await tx.query(
                `SELECT COUNT(*) AS total
         FROM clients.client
         ${where}`,
                params.slice(0, -2),
            );

            // Audit the collection read, including empty pages, without personal data.
            // Row locks keep returned clients' assignments stable until the audit commits.
            await shared.writeAudit(tx, {
                crudAction: "Read",
                entityId: "clients:list",
                agentId: actorId,
                // The search text itself is left out: it may be a name or email.
                afterValue: {
                    page,
                    pageSize,
                    ...(status && { status }),
                    ...(assignedAgentId && { assignedAgentId }),
                    ...(search && { search: true }),
                },
            });

            return {
                items: rows,
                page,
                pageSize,
                totalItems: Number(totals[0].total),
            };
        });
    }

    function listAssigned(agentId, paging) {
        return listClients({ actorId: agentId, agentId, ...paging });
    }

    // Admins see clients across all agents, including Deactivated ones.
    function listAll(adminId, { status, assignedAgentId, search, ...paging }) {
        return listClients({ actorId: adminId, status, assignedAgentId, search, ...paging });
    }

    // Agents read only their assigned clients; Admins (no agentId) read any client.
    // Only the service-token controller path opts out of the Read audit.
    async function getProfile({ actorId, agentId, clientId, auditRead = true }) {
        return db.withTransaction(async (tx) => {
            const { rows } = await tx.query(
                agentId
                    ? `SELECT ${PROFILE_COLUMNS}
         FROM clients.client
         WHERE client_id = $1 AND assigned_agent_id = $2
         FOR SHARE`
                    : `SELECT ${PROFILE_COLUMNS}
         FROM clients.client
         WHERE client_id = $1
         FOR SHARE`,
                agentId ? [clientId, agentId] : [clientId],
            );
            const client = rows[0];
            if (!client)
                throw new shared.AppError("NOT_FOUND", "Client not found");

            // Keep the assignment stable until the user's Read audit commits.
            if (auditRead) {
                await shared.writeAudit(tx, {
                    crudAction: "Read",
                    entityId: client.clientId,
                    agentId: actorId,
                    afterValue: { resource: "client-profile" },
                });
            }
            return client;
        });
    }

    function getAssigned(agentId, clientId) {
        return getProfile({ actorId: agentId, agentId, clientId });
    }

    // Feature 4: the scoring Lambda's page of Active clients, each with its assigned Agent and the
    // IDs of its Active accounts. accountIds [] means no active accounts (scored as Unscored).
    // oldestAccountOpenedAt (null without an Active account) lets scoring tell a client whose accounts are all new
    // apart from an inactive one.
    // Oldest first, so clients created during a run land on later pages, not between them.
    // Service-only read: it does not create a user audit entry.
    async function listActiveAccounts({ clientId, page, pageSize }) {
        return db.withTransaction(async (tx) => {
            const filter = clientId
                ? "c.status = 'Active' AND c.client_id = $1"
                : "c.status = 'Active'";
            const params = clientId ? [clientId] : [];
            const { rows } = await tx.query(
                `SELECT c.client_id AS "clientId",
                c.assigned_agent_id AS "assignedAgentId",
                COALESCE(array_agg(a.account_id::text ORDER BY a.account_id)
                    FILTER (WHERE a.account_id IS NOT NULL), '{}'::text[]) AS "accountIds",
                MIN(a.opened_at) AS "oldestAccountOpenedAt"
         FROM clients.client c
         LEFT JOIN clients.account a ON a.client_id = c.client_id AND a.status = 'Active'
         WHERE ${filter}
         GROUP BY c.client_id
         ORDER BY c.created_at, c.client_id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
                [...params, pageSize, (page - 1) * pageSize],
            );
            const { rows: totals } = await tx.query(
                `SELECT COUNT(*) AS total FROM clients.client c WHERE ${filter}`,
                params,
            );
            return {
                items: rows,
                page,
                pageSize,
                totalItems: Number(totals[0].total),
            };
        });
    }

    async function updateClient({ agentId, clientId, changes }) {
        try {
            return await db.withTransaction(async (tx) => {
                // Lock the row so before-values and the status check stay accurate.
                const { rows } = await tx.query(
                    `SELECT ${PROFILE_COLUMNS}
         FROM clients.client
         WHERE client_id = $1 AND assigned_agent_id = $2
         FOR UPDATE`,
                    [clientId, agentId],
                );
                const before = rows[0];
                if (!before)
                    throw new shared.AppError("NOT_FOUND", "Client not found");
                if (before.status !== "Active")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "A deactivated client cannot be updated.",
                    );
                checkClientUpdate({ ...before, ...changes }, changes);

                const fields = Object.keys(changes).filter(
                    (field) => changes[field] !== before[field],
                );
                if (!fields.length) return before;

                let after;
                try {
                    const assignments = fields.map(
                        (field, i) => `${clientFields[field]} = $${i + 2}`,
                    );
                    const result = await tx.query(
                        `UPDATE clients.client SET ${assignments.join(", ")}
         WHERE client_id = $1 RETURNING ${PROFILE_COLUMNS}`,
                        [clientId, ...fields.map((field) => changes[field])],
                    );
                    after = result.rows[0];
                } catch (error) {
                    throw duplicateContactError(error);
                }
                // One Update row per changed field. Personal values are masked, so
                // auditChanges' own diff could skip a real change; write each row here.
                for (const field of fields) {
                    await shared.writeAudit(tx, {
                        crudAction: "Update",
                        entityId: clientId,
                        attributeName: field,
                        beforeValue: maskAuditValue(field, before[field]),
                        afterValue: maskAuditValue(field, after[field]),
                        agentId,
                    });
                }
                return after;
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            // PostgreSQL errors can include submitted personal data; do not log them.
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "The update could not be confirmed. Reload the client and try again.",
            );
        }
    }

    async function deactivateClient({ agentId, clientId, reason }) {
        try {
            return await db.withTransaction(async (tx) => {
                const { rows } = await tx.query(
                    `SELECT ${PROFILE_COLUMNS}
         FROM clients.client
         WHERE client_id = $1 AND assigned_agent_id = $2
         FOR UPDATE`,
                    [clientId, agentId],
                );
                const before = rows[0];
                if (!before)
                    throw new shared.AppError("NOT_FOUND", "Client not found");
                if (before.status === "Deactivated")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "This client is already deactivated.",
                    );
                // Retained, not deleted: the agent's active list filters on status.
                const updated = await tx.query(
                    `UPDATE clients.client
         SET status = 'Deactivated', deactivation_reason = $2
         WHERE client_id = $1 RETURNING ${PROFILE_COLUMNS}`,
                    [clientId, reason],
                );
                const after = updated.rows[0];
                await shared.auditChanges(tx, {
                    entityId: clientId,
                    agentId,
                    before,
                    after,
                    fields: ["status", "deactivationReason"],
                });
                return after;
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Deactivation could not be confirmed. Reload the client and try again.",
            );
        }
    }

    // Admins only. Accounts are left as they are: closed accounts stay Closed.
    async function reactivateClient({ adminId, clientId, reason, assignedAgentId }) {
        try {
            return await db.withTransaction(async (tx) => {
                await tx.query("SET LOCAL lock_timeout = '5s'");
                const { rows } = await tx.query(
                    `SELECT ${PROFILE_COLUMNS}
                    FROM clients.client
                    WHERE client_id = $1
                    FOR UPDATE`,
                    [clientId],
                );
                const before = rows[0];
                if (!before)
                    throw new shared.AppError("NOT_FOUND", "Client not found");
                if (before.status !== "Deactivated")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "This client is already active.",
                    );
                // The previous agent may have left since, so whoever is assigned is checked.
                const agentId = assignedAgentId ?? before.assignedAgentId;
                if (!(await isActiveAgent(agentId, { callService })))
                    invalid(
                        "assignedAgentId",
                        assignedAgentId
                            ? "Choose an active Agent."
                            : "The previous agent is no longer active. Choose an active Agent.",
                    );
                // Email and phone stay unique across deactivated clients, so nothing can clash here.
                const updated = await tx.query(
                    `UPDATE clients.client
                    SET status = 'Active', deactivation_reason = NULL, assigned_agent_id = $2
                    WHERE client_id = $1 RETURNING ${PROFILE_COLUMNS}`,
                    [clientId, agentId],
                );
                const after = updated.rows[0];
                // The cleared deactivationReason keeps its old value in the audit row.
                // There is no column for the reactivation reason, so only the audit records it.
                await shared.auditChanges(tx, {
                    entityId: clientId,
                    agentId: adminId,
                    before: { ...before, reactivationReason: null },
                    after: { ...after, reactivationReason: reason },
                    fields: [
                        "status",
                        "assignedAgentId",
                        "deactivationReason",
                        "reactivationReason",
                    ],
                });
                return after;
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Reactivation could not be confirmed. Reload the client and try again.",
            );
        }
    }

    async function createManual({
        agentId,
        idempotencyKey,
        input,
        file,
        document,
    }) {
        const requestHash = createHash("sha256")
            .update(JSON.stringify({ input, document }))
            .digest("hex");
        const verificationStatus = "Verified";
        try {
            return await db.withTransaction(async (tx) => {
                // Bounded waits for concurrent submissions. The S3 operation is bounded too.
                await tx.query("SET LOCAL lock_timeout = '5s'");
                await tx.query("SET LOCAL statement_timeout = '20s'");
                const claim = await tx.query(
                    `INSERT INTO clients.command_result
          (actor_id, route, key_value, request_hash) VALUES ($1,$2,$3,$4)
          ON CONFLICT (actor_id, route, key_value) DO NOTHING RETURNING key_value`,
                    [agentId, ROUTE, idempotencyKey, requestHash],
                );

                if (!claim.rowCount) {
                    const { rows } = await tx.query(
                        `SELECT request_hash, response_body
            FROM clients.command_result WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                        [agentId, ROUTE, idempotencyKey],
                    );
                    const previous = rows[0];
                    if (previous?.request_hash !== requestHash) {
                        throw new shared.AppError(
                            "IDEMPOTENCY_CONFLICT",
                            "This submission key was used with different details or a different file.",
                        );
                    }
                    if (!previous.response_body)
                        throw new shared.AppError(
                            "DEPENDENCY_UNAVAILABLE",
                            "This submission is still being processed. Retry it.",
                        );
                    // Replaying a saved result must not restore access after reassignment.
                    const allowed = await tx.query(
                        `SELECT client_id FROM clients.client
            WHERE client_id=$1 AND assigned_agent_id=$2 FOR SHARE`,
                        [previous.response_body.clientId, agentId],
                    );
                    if (!allowed.rowCount)
                        throw new shared.AppError(
                            "NOT_FOUND",
                            "Client not found",
                        );
                    return previous.response_body;
                }

                // Insert first to catch unique email/phone conflicts before uploading.
                // Nothing is visible outside this transaction until all work commits.
                const clientId = await createClientRecord(tx, {
                    input,
                    agentId,
                    assignedAgentId: agentId,
                    verificationStatus,
                    source: "ManualUpload",
                });
                const objectKey = `manual/${agentId}/${idempotencyKey}/${requestHash}.${document.extension}`;
                const stored = await storage.ensureUploaded({
                    objectKey,
                    bytes: file.buffer,
                    document,
                });
                const documentId = await createDocumentRecord(tx, {
                    clientId,
                    identityType: input.identityType,
                    expiryDate: input.expiryDate,
                    stored,
                    document,
                    agentId,
                });
                const result = { clientId, documentId, verificationStatus };
                await tx.query(
                    `UPDATE clients.command_result SET response_status=201, response_body=$4
          WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                    [agentId, ROUTE, idempotencyKey, result],
                );
                return result;
            });
        } catch (error) {
            // Never delete the S3 object here: COMMIT may have succeeded even when its
            // acknowledgement was lost. A retry reuses the same immutable object key.
            if (error instanceof shared.AppError) throw error;
            // PostgreSQL errors can include submitted personal data; do not log them.
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Client creation could not be confirmed. Retry the same submission.",
            );
        }
    }

    /**
     * Path 2 (Feature 6 confirm): Documents Service calls POST /api/clients with a
     * service token on behalf of the Agent who reviewed the onboarding job. The ID
     * image is already in S3 under onboarding/{jobId}/, so nothing is uploaded here:
     * the ClientDocument points at that object (checked with HEAD) and keeps the
     * extracted fields and confidence.
     */
    async function createFromOnboarding({
        agentId,
        onboardingJobId,
        idempotencyKey,
        input,
        objectKey,
        extractedFields,
        confidenceScore,
    }) {
        const requestHash = createHash("sha256")
            .update(
                JSON.stringify({
                    input,
                    onboardingJobId,
                    objectKey,
                    extractedFields,
                    confidenceScore,
                }),
            )
            .digest("hex");
        const verificationStatus = "Verified";
        try {
            return await db.withTransaction(async (tx) => {
                await tx.query("SET LOCAL lock_timeout = '5s'");
                await tx.query("SET LOCAL statement_timeout = '20s'");
                // Same claim table as Path 1. A rejected attempt rolls the claim back,
                // so the agent can correct the fields and retry with the same key.
                const claim = await tx.query(
                    `INSERT INTO clients.command_result
          (actor_id, route, key_value, request_hash) VALUES ($1,$2,$3,$4)
          ON CONFLICT (actor_id, route, key_value) DO NOTHING RETURNING key_value`,
                    [agentId, ONBOARDING_ROUTE, idempotencyKey, requestHash],
                );
                if (!claim.rowCount) {
                    const { rows } = await tx.query(
                        `SELECT request_hash, response_body
            FROM clients.command_result WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                        [agentId, ONBOARDING_ROUTE, idempotencyKey],
                    );
                    const previous = rows[0];
                    if (previous?.request_hash !== requestHash) {
                        throw new shared.AppError(
                            "IDEMPOTENCY_CONFLICT",
                            "This onboarding job was already confirmed with different details.",
                        );
                    }
                    if (!previous.response_body)
                        throw new shared.AppError(
                            "DEPENDENCY_UNAVAILABLE",
                            "This submission is still being processed. Retry it.",
                        );
                    return previous.response_body;
                }

                let clientId;
                try {
                    clientId = await createClientRecord(tx, {
                        input,
                        agentId,
                        assignedAgentId: agentId,
                        verificationStatus,
                        source: "AutofillExtraction",
                        onboardingJobId,
                        idempotencyKey,
                    });
                } catch (error) {
                    if (
                        shared.isUniqueViolation(error) &&
                        error.constraint === "client_onboarding_job_id_key"
                    ) {
                        throw new shared.AppError(
                            "DUPLICATE",
                            "A client was already created from this onboarding job.",
                        );
                    }
                    throw error;
                }
                const stored = await storage.describeUpload({ objectKey });
                const documentId = await createDocumentRecord(tx, {
                    clientId,
                    identityType: input.identityType,
                    expiryDate: input.expiryDate,
                    stored,
                    document: stored,
                    agentId,
                    source: "AutofillExtraction",
                    extractedFields,
                    confidenceScore,
                });
                const result = { clientId, documentId, verificationStatus };
                await tx.query(
                    `UPDATE clients.command_result SET response_status=201, response_body=$4
          WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                    [agentId, ONBOARDING_ROUTE, idempotencyKey, result],
                );
                return result;
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            // PostgreSQL errors can include submitted personal data; do not log them.
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Client creation could not be confirmed. Retry the same submission.",
            );
        }
    }

    async function createAccount({ clientId, agentId, input, idempotencyKey }) {
        // Route includes the client so a retry key is scoped to both actor and client.
        const route = `POST /api/clients/${clientId}/accounts`;
        const hash = createHash("sha256")
            .update(JSON.stringify(input))
            .digest("hex");
        try {
            return await db.withTransaction(async (tx) => {
                await tx.query("SET LOCAL lock_timeout = '5s'");
                await tx.query("SET LOCAL statement_timeout = '20s'");
                const claim = await tx.query(
                    `INSERT INTO clients.command_result
          (actor_id, route, key_value, request_hash) VALUES ($1,$2,$3,$4)
          ON CONFLICT (actor_id, route, key_value) DO NOTHING RETURNING key_value`,
                    [agentId, route, idempotencyKey, hash],
                );
                // Recheck ownership even when returning an already committed result.
                const client = await assignedClient(tx, clientId, agentId);
                if (!claim.rowCount) {
                    const { rows } = await tx.query(
                        `SELECT request_hash, response_body FROM clients.command_result
            WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                        [agentId, route, idempotencyKey],
                    );
                    const previous = rows[0];
                    if (previous?.request_hash !== hash)
                        throw new shared.AppError(
                            "IDEMPOTENCY_CONFLICT",
                            "This submission key was used with different account details.",
                        );
                    if (!previous.response_body)
                        throw new shared.AppError(
                            "DEPENDENCY_UNAVAILABLE",
                            "Account creation is still being processed. Retry the same submission.",
                        );
                    await shared.writeAudit(tx, {
                        crudAction: "Read",
                        entityId: previous.response_body.accountId,
                        agentId,
                    });
                    return previous.response_body;
                }
                if (client.status !== "Active")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "Accounts cannot be opened for a deactivated client.",
                    );
                if (client.verification_status !== "Verified")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "Verify the client before opening an account.",
                    );

                const { rows } = await tx.query(
                    `INSERT INTO clients.account
          (client_id, account_type, currency, branch_id, initial_deposit, created_by)
          VALUES ($1,$2,$3,$4,$5,$6)
          RETURNING ${ACCOUNT_COLUMNS}`,
                    [
                        clientId,
                        input.type,
                        input.currency,
                        input.branchId,
                        input.initialDeposit,
                        agentId,
                    ],
                );
                // Normalize dates before saving so first responses and retries are identical.
                const account = {
                    ...rows[0],
                    openedAt: new Date(rows[0].openedAt).toISOString(),
                };
                await shared.writeAudit(tx, {
                    crudAction: "Create",
                    entityId: account.accountId,
                    agentId,
                    afterValue: { entityType: "Account", clientId },
                });
                await tx.query(
                    `UPDATE clients.command_result SET response_status=201, response_body=$4
          WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
                    [agentId, route, idempotencyKey, account],
                );
                return account;
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Account creation could not be confirmed. Retry the same submission.",
            );
        }
    }

    // Which client owns each account, for transaction ingestion's ownership check. Every existing account is
    // returned (with its currency, which transaction-service shows next to amounts), Closed ones and those of deactivated
    // clients too, and unknown IDs are left out. It is a
    // machine-to-machine check, not a user action, so it is not audited.
    async function lookupAccounts(accountIds) {
        const { rows } = await db.query(
            `SELECT account_id AS "accountId", client_id AS "clientId", status AS "accountStatus", currency
       FROM clients.account WHERE account_id = ANY($1::uuid[])`,
            [accountIds],
        );
        return { accounts: rows };
    }

    // Agents list their assigned clients' accounts; Admins (no agentId) any client's,
    // read-only. The read is audited under whoever made it.
    // Only the service-token controller path opts out of the Read audit.
    async function listAccounts({ clientId, agentId, actorId = agentId, auditRead = true }) {
        const items = await db.withTransaction(async (tx) => {
            if (agentId) {
                await assignedClient(tx, clientId, agentId);
            } else {
                const client = await tx.query(
                    "SELECT client_id FROM clients.client WHERE client_id=$1 FOR SHARE",
                    [clientId],
                );
                if (!client.rowCount)
                    throw new shared.AppError("NOT_FOUND", "Client not found");
            }
            const { rows } = await tx.query(
                `SELECT ${ACCOUNT_COLUMNS} FROM clients.account
        WHERE client_id=$1 ORDER BY opened_at DESC, account_id DESC`,
                [clientId],
            );
            if (auditRead) {
                await shared.writeAudit(tx, {
                    crudAction: "Read",
                    entityId: clientId,
                    agentId: actorId,
                    afterValue: { entityType: "AccountList" },
                });
            }
            return rows;
        });
        // Balances are fetched after the read commits, in one call for all accounts.
        // Reading tolerates a gap: if transaction-service is down, balances are null.
        let balances = new Map();
        try {
            balances = await getAccountBalances(items, { callService });
        } catch {
            shared.logger.warn("Account balances unavailable for account list", {
                accountCount: items.length,
            });
        }
        return {
            items: items.map((account) => ({
                ...account,
                balance: balances.get(account.accountId)?.balance ?? null,
                balanceAsOf:
                    balances.get(account.accountId)?.balanceAsOf ?? null,
            })),
        };
    }

    async function closeAccount({ accountId, agentId, reason }) {
        try {
            return await db.withTransaction(async (tx) => {
                await tx.query("SET LOCAL lock_timeout = '5s'");
                // An account's client never changes, so it can be read before locking.
                const owner = await tx.query(
                    "SELECT client_id FROM clients.account WHERE account_id = $1",
                    [accountId],
                );
                if (!owner.rows[0])
                    throw new shared.AppError("NOT_FOUND", "Account not found");
                // Share-lock the client so the assignment holds; another Agent's
                // client gets the same 404 as a missing account.
                await assignedClient(tx, owner.rows[0].client_id, agentId).catch(
                    (error) => {
                        if (error.code !== "NOT_FOUND") throw error;
                        throw new shared.AppError(
                            "NOT_FOUND",
                            "Account not found",
                        );
                    },
                );
                const { rows } = await tx.query(
                    `SELECT ${ACCOUNT_COLUMNS} FROM clients.account
        WHERE account_id = $1 FOR UPDATE`,
                    [accountId],
                );
                const before = rows[0];
                if (before.status === "Closed")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "This account is already closed.",
                    );

                // Never close on an unchecked balance: DEPENDENCY_UNAVAILABLE propagates
                // and the transaction rolls back, leaving the account open.
                const { balance, balanceAsOf, pendingCount } = (
                    await getAccountBalances([before], { callService })
                ).get(accountId);
                if (balance !== "0.00")
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "The account balance must be zero before it can be closed.",
                    );
                if (pendingCount > 0)
                    throw new shared.AppError(
                        "INVALID_STATE",
                        "The account has pending transactions.",
                    );

                const updated = await tx.query(
                    `UPDATE clients.account SET status = 'Closed', closure_reason = $2
        WHERE account_id = $1 RETURNING ${ACCOUNT_COLUMNS}`,
                    [accountId, reason],
                );
                const after = updated.rows[0];
                // Account audit rows carry entityType and clientId, as on creation.
                const value = (field, account) => ({
                    entityType: "Account",
                    clientId: account.clientId,
                    value: account[field],
                });
                await shared.auditChanges(tx, {
                    entityId: accountId,
                    agentId,
                    before: {
                        accountStatus: value("status", before),
                        closureReason: value("closureReason", before),
                    },
                    after: {
                        accountStatus: value("status", after),
                        closureReason: value("closureReason", after),
                    },
                    fields: ["accountStatus", "closureReason"],
                });
                return { ...after, balance, balanceAsOf };
            });
        } catch (error) {
            if (error instanceof shared.AppError) throw error;
            throw new shared.AppError(
                "DEPENDENCY_UNAVAILABLE",
                "Account closure could not be confirmed. Reload the accounts and try again.",
            );
        }
    }
    return {
        listAssigned,
        listAll,
        getAssigned,
        listActiveAccounts,
        getProfile,
        updateClient,
        deactivateClient,
        reactivateClient,
        createManual,
        createFromOnboarding,
        createAccount,
        listAccounts,
        lookupAccounts,
        closeAccount,
    };
}

module.exports = { createClients, createClientRecord };
