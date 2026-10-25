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
    // Before /:clientId, so "active-accounts" is never read as a client ID.
    router.get(
        "/active-accounts",
        shared.requireService(),
        controller.activeAccounts,
    );
    router.get("/:clientId", agentAdminOrService, controller.get);
    router.put("/:clientId", shared.requireRole("Agent"), controller.update);
    router.put(
        "/:clientId/deactivate",
        shared.requireRole("Agent"),
        controller.deactivate,
    );
    router.put(
        "/:clientId/reactivate",
        shared.requireRole("Admin"),
        controller.reactivate,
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
    // Path 1: a signed-in Agent (multipart). Service tokens skip to Path 2.
    router.post(
        "/",
        (req, res, next) => next(req.user ? undefined : "route"),
        shared.requireRole("Agent"),
        requireSubmissionKey,
        uploadDocument,
        controller.create,
    );
    // Path 2: Documents Service confirming an onboarding job (JSON, service token).
    router.post(
        "/",
        shared.requireService(),
        requireSubmissionKey,
        controller.createFromOnboarding,
    );
    return router;
}

// Mounted at /api/accounts. Account creation stays under /api/clients/:clientId/accounts.
function createAccountsRouter(controller) {
    const router = express.Router();
    // Transaction ingestion's ownership check: service tokens only, so user tokens are refused.
    router.post("/lookup", shared.requireService(), controller.lookupAccounts);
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
