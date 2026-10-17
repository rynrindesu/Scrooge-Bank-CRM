"use strict";

/** Argument checks shared by the stub and api complaint sources. */

const { ComplaintSourceError } = require("../errors");

/** clientIds as a de-duplicated list of lowercase strings. */
function normaliseClientIds(clientIds) {
    if (clientIds === null || typeof clientIds !== "object" || typeof clientIds[Symbol.iterator] !== "function") {
        throw new ComplaintSourceError("invalid_request", "clientIds must be a list of client IDs", undefined, [
            { index: null, field: "clientIds", issue: "must be a list" },
        ]);
    }
    const ids = [...clientIds];
    const bad = ids.findIndex((id) => typeof id !== "string" || id.trim() === "");
    if (bad !== -1) {
        throw new ComplaintSourceError("invalid_request", "Every client ID must be a non-empty string", undefined, [
            { index: bad, field: "clientIds", issue: "must be a non-empty string" },
        ]);
    }
    return [...new Set(ids.map((id) => id.trim().toLowerCase()))];
}

module.exports = { normaliseClientIds };
