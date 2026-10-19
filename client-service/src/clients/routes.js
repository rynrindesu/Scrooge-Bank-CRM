"use strict";

const express = require("express");
const shared = require("@crm/shared");
const { uploadDocument } = require("../middleware/upload");
const { requireSubmissionKey } = require("../middleware/idempotency");

// An Agent, an Admin or an internal service. A service token only gets this far on the routes that
// app.js lists in serviceRoutes, so using this guard on a route does not open it to services by itself.
function agentAdminOrService(req, res, next) {
    if (req.caller && req.caller.type === "service") return next();
    return shared.requireRole("Agent", "Admin")(req, res, next);
}

function createClientsRouter(controller) {
    const router = express.Router();
    router.get("/", shared.requireRole("Agent"), controller.list);
    router.get("/:clientId", agentAdminOrService, controller.get);
    router.put("/:clientId", shared.requireRole("Agent"), controller.update);
    router.put(
        "/:clientId/deactivate",
        shared.requireRole("Agent"),
        controller.deactivate,
    );
    router.get(
        "/:clientId/accounts",
        shared.requireRole("Agent", "Admin"),
        controller.listAccounts,
    );
    // Account requests validate query, content type and client ID before the retry key.
    router.post(
        "/:clientId/accounts",
        shared.requireRole("Agent"),
        controller.createAccount,
    );
    router.post(
        "/",
        shared.requireRole("Agent"),
        requireSubmissionKey,
        uploadDocument,
        controller.create,
    );
    return router;
}

// Mounted at /api/accounts. Account creation stays under /api/clients/:clientId/accounts.
function createAccountsRouter(controller) {
    const router = express.Router();
    router.put(
        "/:accountId/close",
        shared.requireRole("Agent"),
        controller.closeAccount,
    );
    return router;
}

// Mounted at the full path /api/admin/clients (the ALB does not strip prefixes).
function createAdminClientsRouter(controller) {
    const router = express.Router();
    router.get("/", shared.requireRole("Admin"), controller.listAll);
    return router;
}

module.exports = {
    createClientsRouter,
    createAccountsRouter,
    createAdminClientsRouter,
};
