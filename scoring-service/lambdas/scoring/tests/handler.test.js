"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseMessage, InvalidMessageError } = require("../src/message");
const { createHandler } = require("../src/handler");
const { uuidV5, runIdFor } = require("../src/ids");
const { makeDeps, client, ADMIN, silent } = require("./helpers");

const record = (body, messageId = "0f0f0f0f-1111-4111-8111-000000000001") => ({ messageId, body: typeof body === "string" ? body : JSON.stringify(body) });
const RUN_ID = "22222222-2222-4222-8222-222222222222";

test("message: the schedule's message, an Admin run and a page are accepted", () => {
    assert.deepEqual(parseMessage(record({ type: "run", triggeredBy: "Scheduled" })),
        { type: "run", triggeredBy: "Scheduled", requestedBy: null, clientId: null, requestId: undefined });
    assert.deepEqual(parseMessage(record({ type: "run", triggeredBy: "Admin", requestedBy: ADMIN.toUpperCase(), clientId: client(1).clientId, requestId: RUN_ID })),
        { type: "run", triggeredBy: "Admin", requestedBy: ADMIN, clientId: client(1).clientId, requestId: RUN_ID });
    assert.deepEqual(parseMessage(record({ type: "page", runId: RUN_ID, page: 2 })), { type: "page", runId: RUN_ID, page: 2, requestId: undefined });
});

test("message: malformed messages are rejected by field name", () => {
    const bad = [
        "not json",
        "[]",
        { type: "delete" },
        { type: "run", triggeredBy: "Nightly" },
        { type: "run", triggeredBy: "Admin" },
        { type: "run", triggeredBy: "Scheduled", requestedBy: ADMIN },
        { type: "run", triggeredBy: "Scheduled", clientId: "x" },
        { type: "run", triggeredBy: "Scheduled", requestId: "abc" },
        { type: "page", runId: "x", page: 1 },
        { type: "page", runId: RUN_ID, page: 0 },
        { type: "page", runId: RUN_ID, page: "1" },
    ];
    for (const body of bad) {
        assert.throws(() => parseMessage(record(body)), (err) => err instanceof InvalidMessageError && Array.isArray(err.details) && err.details.length > 0);
    }
});

test("handler: a run message starts a run, a page message scores it", async () => {
    const deps = makeDeps({ clients: [client(1)] });
    const handler = createHandler({ deps, logger: silent });
    await handler({ Records: [record({ type: "run", triggeredBy: "Scheduled" }, "msg-1")] }, { awsRequestId: "req" });
    assert.deepEqual(deps.sent[0].pages, [1]);
    const runId = runIdFor("msg-1");
    await handler({ Records: [record({ type: "page", runId, page: 1 })] }, {});
    assert.equal(deps.store.state.scores.length, 1);
});

test("handler: an invalid message is logged by field name and thrown, so it ends in the DLQ", async () => {
    const errors = [];
    const logger = { ...silent, error: (msg, meta) => errors.push({ msg, meta }) };
    const handler = createHandler({ deps: makeDeps(), logger });
    await assert.rejects(handler({ Records: [record({ type: "page", runId: "secret-value", page: 1 })] }, {}), InvalidMessageError);
    assert.equal(errors[0].msg, "Invalid scoring message");
    assert.doesNotMatch(JSON.stringify(errors), /secret-value/);
});

test("ids: UUID v5 is repeatable and matches the RFC 4122 test vector", () => {
    // Python: uuid.uuid5(uuid.NAMESPACE_URL, "https://example.com") == 4fd35a71-71ef-5a55-a9d9-aa75c889a6d0
    assert.equal(uuidV5("https://example.com"), "4fd35a71-71ef-5a55-a9d9-aa75c889a6d0");
    assert.equal(runIdFor("m-1"), runIdFor("m-1"));
    assert.notEqual(runIdFor("m-1"), runIdFor("m-2"));
});
