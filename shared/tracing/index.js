"use strict";
/**
 * X-Request-Id handling. Reuses a valid incoming ID or creates one,
 * returns it in the response, and puts it in the request context so logs and
 * outbound service calls carry it automatically.
 */
const { randomUUID } = require("node:crypto");
const { runWithContext } = require("../context");

const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function requestId() {
    return (req, res, next) => {
        const incoming = req.headers["x-request-id"];
        const id =
            typeof incoming === "string" && VALID_REQUEST_ID.test(incoming)
                ? incoming
                : randomUUID();
        req.requestId = id;
        res.setHeader("X-Request-Id", id);
        runWithContext({ requestId: id }, () => next());
    };
}

module.exports = { requestId };
