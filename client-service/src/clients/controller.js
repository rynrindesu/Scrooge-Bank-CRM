"use strict";

const {
    invalid,
    uuidParameter,
    clientIdParameter,
    clientStatusParameter,
    searchParameter,
    pagination,
} = require("../validation/params");
const { submissionKey } = require("../middleware/idempotency");
const {
    validateClientInput,
    validateOnboardingInput,
    validateClientUpdate,
    validateReason,
    validateReactivation,
    validateAccountInput,
} = require("./validation");
const { validateDocument } = require("../documents/service");

function createClientsController(service) {
    async function list(req, res) {
        const paging = pagination(req.query);
        res.json(await service.listAssigned(req.user.userId, paging));
    }

    async function listAll(req, res) {
        const paging = pagination(req.query, ["status", "assignedAgentId", "search"]);
        const status = clientStatusParameter(req.query.status);
        const assignedAgentId =
            req.query.assignedAgentId === undefined
                ? undefined
                : uuidParameter(req.query.assignedAgentId, "assignedAgentId").toLowerCase();
        const search = searchParameter(req.query.search);
        res.json(
            await service.listAll(req.user.userId, { ...paging, status, assignedAgentId, search }),
        );
    }

    async function get(req, res) {
        const clientId = clientIdParameter(req.params.clientId);
        // Admins and internal services view any client's profile; Agents only their own. A service has
        // no req.user, so it has no assigned Agent to check, and its read is audited under its client id.
        if (!req.user) {
            return res.json(
                await service.getProfile({ actorId: req.caller.clientId, clientId }),
            );
        }
        if (req.user.role === "Admin") {
            return res.json(
                await service.getProfile({ actorId: req.user.userId, clientId }),
            );
        }
        res.json(await service.getAssigned(req.user.userId, clientId));
    }

    // Feature 4 scoring Lambda only (service token): Active clients and their Active account IDs.
    async function activeAccounts(req, res) {
        const paging = pagination(req.query, ["clientId"]);
        const clientId =
            req.query.clientId === undefined
                ? undefined
                : clientIdParameter(req.query.clientId).toLowerCase();
        res.json(
            await service.listActiveAccounts({
                actorId: req.caller.clientId,
                clientId,
                ...paging,
            }),
        );
    }

    async function update(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit client details as application/json.");
        const clientId = clientIdParameter(req.params.clientId).toLowerCase();
        const changes = validateClientUpdate(req.body);
        res.json(
            await service.updateClient({
                agentId: req.user.userId,
                clientId,
                changes,
            }),
        );
    }

    async function deactivate(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit the reason as application/json.");
        const clientId = clientIdParameter(req.params.clientId).toLowerCase();
        const reason = validateReason(req.body);
        res.json(
            await service.deactivateClient({
                agentId: req.user.userId,
                clientId,
                reason,
            }),
        );
    }

    async function reactivate(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit the reason as application/json.");
        const clientId = clientIdParameter(req.params.clientId).toLowerCase();
        const { reason, assignedAgentId } = validateReactivation(req.body);
        res.json(
            await service.reactivateClient({
                adminId: req.user.userId,
                clientId,
                reason,
                assignedAgentId,
            }),
        );
    }

    async function listAccounts(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        const clientId = clientIdParameter(req.params.clientId).toLowerCase();
        // Admins and internal services read any client's accounts (read-only); Agents only their own
        // clients'. A service has no req.user, so no assigned Agent to check, and its read is audited
        // under its client id.
        if (!req.user) {
            return res.json(
                await service.listAccounts({ clientId, actorId: req.caller.clientId }),
            );
        }
        res.json(
            await service.listAccounts(
                req.user.role === "Admin"
                    ? { clientId, actorId: req.user.userId }
                    : { clientId, agentId: req.user.userId },
            ),
        );
    }

    async function createAccount(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit account details as application/json.");
        const clientId = clientIdParameter(req.params.clientId).toLowerCase();
        const idempotencyKey = submissionKey(req.get("Idempotency-Key"));
        const input = validateAccountInput(req.body);
        res.status(201).json(
            await service.createAccount({
                clientId,
                agentId: req.user.userId,
                input,
                idempotencyKey,
            }),
        );
    }

    // Service tokens only (the route is guarded in routes.js). The body is { accountIds: [...] }: UUID strings,
    // at most 100 different ones. Repeats are fine and are looked up once.
    async function lookupAccounts(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit the account IDs as application/json.");
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body))
            invalid("payload", "Send an object with accountIds.");
        for (const field of Object.keys(body)) {
            if (field !== "accountIds") invalid(field, "Unsupported field.");
        }
        if (!Array.isArray(body.accountIds))
            invalid("accountIds", "Must be a list of account IDs.");
        const accountIds = [
            ...new Set(
                body.accountIds.map((id) =>
                    typeof id === "string"
                        ? uuidParameter(id, "accountIds").toLowerCase()
                        : invalid("accountIds", "Every account ID must be a UUID."),
                ),
            ),
        ];
        if (accountIds.length < 1 || accountIds.length > 100)
            invalid("accountIds", "Send between 1 and 100 different account IDs.");
        res.json(await service.lookupAccounts(accountIds));
    }

    async function closeAccount(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit the reason as application/json.");
        const accountId = uuidParameter(
            req.params.accountId,
            "accountId",
        ).toLowerCase();
        const reason = validateReason(req.body);
        res.json(
            await service.closeAccount({
                accountId,
                agentId: req.user.userId,
                reason,
            }),
        );
    }

    async function create(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (
            Object.keys(req.body || {}).some((field) => field !== "payload") ||
            typeof req.body?.payload !== "string"
        ) {
            invalid("payload", "Provide one JSON client payload.");
        }
        let raw;
        try {
            raw = JSON.parse(req.body.payload);
        } catch {
            invalid("payload", "Client details must be valid JSON.");
        }
        const document = validateDocument(req.file);
        const input = validateClientInput(raw);
        const result = await service.createManual({
            agentId: req.user.userId,
            idempotencyKey: req.submissionKey,
            input,
            file: req.file,
            document,
        });
        res.status(201).json(result);
    }

    // Path 2: Documents Service confirms an onboarding job (service token only).
    async function createFromOnboarding(req, res) {
        if (Object.keys(req.query).length)
            invalid("query", "Query parameters are not accepted.");
        if (!req.is("application/json"))
            invalid("payload", "Submit onboarding details as application/json.");
        const { input, ...details } = validateOnboardingInput(req.body);
        res.status(201).json(
            await service.createFromOnboarding({
                ...details,
                idempotencyKey: req.submissionKey,
                input,
            }),
        );
    }

    return {
        list,
        createFromOnboarding,
        listAll,
        get,
        activeAccounts,
        update,
        deactivate,
        reactivate,
        create,
        listAccounts,
        lookupAccounts,
        createAccount,
        closeAccount,
    };
}

module.exports = { createClientsController };
