"use strict";

/**
 * Unit tests for the ingestion Lambda's SQS handler.
 *
 * Verifies that the handler validates incoming messages, forwards valid
 * messages to the ingestion function, manages request context and logging,
 * and throws errors when SQS should retry.
 *
 * Uses a fake processMessage function and captures logger output,
 * so tests run without AWS services or actual transaction ingestion.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { getContext } = require("@crm/shared/context");
const { createLogger } = require("@crm/shared/logging");
const { createHandler } = require("../src/handler");
const { InvalidMessageError } = require("../src/message");

const MESSAGE_ID = "5f9c1c52-3d6b-4d4e-9d52-6d9a2e0b7a11";
const MESSAGE_ID_2 = "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const REQUEST_ID = "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c";
const AWS_REQUEST_ID = "c1c2c3c4-d1d2-4d3d-8d4d-e1e2e3e4e5e6";

const sqsRecord = (body, messageId = MESSAGE_ID) => ({
    messageId,
    receiptHandle: "handle",
    body: typeof body === "string" ? body : JSON.stringify(body),
});
const eventOf = (...records) => ({ Records: records });
const eventDriven = (requestId = REQUEST_ID) => ({
    triggeredBy: "EventDriven",
    requestedBy: null,
    requestId,
});
const lambdaContext = { awsRequestId: AWS_REQUEST_ID };

/**
 * Create a handler with a fake ingestion function and captured logs.
 * Tracks messages passed to processMessage and allows tests to simulate
 * successful processing or failures.
 */
function setup(behaviour = async () => {}) {
    const calls = [];
    const lines = [];
    const logger = createLogger({
        service: "test-service",
        write: (line) => lines.push(JSON.parse(line)),
    });
    const handler = createHandler({
        processMessage: async (message) => {
            calls.push({ message, requestId: getContext().requestId });
            return behaviour(message);
        },
        logger,
    });
    return { handler, calls, lines };
}

test("processes a valid EventDriven message and acknowledges it", async () => {
    const { handler, calls } = setup();
    const result = await handler(eventOf(sqsRecord(eventDriven())), lambdaContext);
    assert.equal(result, undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].message, {
        triggeredBy: "EventDriven",
        requestedBy: null,
        requestId: REQUEST_ID,
    });
});

test("processes a valid Admin message", async () => {
    const { handler, calls } = setup();
    await handler(
        eventOf(
            sqsRecord({ triggeredBy: "Admin", requestedBy: "user-123", requestId: REQUEST_ID }),
        ),
        lambdaContext,
    );
    assert.equal(calls[0].message.triggeredBy, "Admin");
    assert.equal(calls[0].message.requestedBy, "user-123");
});

test("runs processMessage inside runWithContext with the message's requestId", async () => {
    const { handler, calls } = setup();
    await handler(eventOf(sqsRecord(eventDriven())), lambdaContext);
    assert.equal(calls[0].requestId, REQUEST_ID);
    assert.equal(getContext().requestId, undefined, "context must not leak out of the handler");
});

test("a message without requestId runs under the SQS messageId", async () => {
    const { handler, calls, lines } = setup();
    await handler(
        eventOf(sqsRecord({ triggeredBy: "EventDriven", requestedBy: null })),
        lambdaContext,
    );
    assert.equal(calls[0].message.requestId, MESSAGE_ID);
    assert.equal(calls[0].requestId, MESSAGE_ID);
    assert.ok(lines.every((l) => l.requestId === MESSAGE_ID));
});

test("logs received and processed lines that carry the requestId", async () => {
    const { handler, lines } = setup();
    await handler(eventOf(sqsRecord(eventDriven())), lambdaContext);
    assert.deepEqual(
        lines.map((l) => l.message),
        ["Ingestion message received", "Ingestion message processed"],
    );
    for (const line of lines) {
        assert.equal(line.requestId, REQUEST_ID);
        assert.equal(line.level, "info");
        assert.equal(line.messageId, MESSAGE_ID);
    }
    assert.equal(lines[0].triggeredBy, "EventDriven");
});

test("malformed JSON fails the invocation so SQS can retry; nothing is processed", async () => {
    const { handler, calls, lines } = setup();
    await assert.rejects(
        handler(eventOf(sqsRecord("{not json SECRET-MARKER")), lambdaContext),
        (err) => err instanceof InvalidMessageError && err.details[0].field === "body",
    );
    assert.equal(calls.length, 0);

    const error = lines.find((l) => l.level === "error");
    assert.equal(error.message, "Invalid ingestion message");
    assert.equal(error.failureKind, "invalid_message");
    assert.equal(error.messageId, MESSAGE_ID);
    assert.equal(error.requestId, MESSAGE_ID);
    assert.doesNotMatch(JSON.stringify(lines), /SECRET-MARKER/, "the raw body must not be logged");
});

test("an invalid field fails the invocation and logs the field names only", async () => {
    const { handler, calls, lines } = setup();
    await assert.rejects(
        handler(
            eventOf(sqsRecord({ triggeredBy: "Cron", requestedBy: null, requestId: "LEAKY-ID" })),
            lambdaContext,
        ),
        InvalidMessageError,
    );
    assert.equal(calls.length, 0);
    const error = lines.find((l) => l.level === "error");
    assert.deepEqual(error.details.map((d) => d.field).sort(), ["requestId", "triggeredBy"]);
    assert.doesNotMatch(JSON.stringify(lines), /LEAKY-ID|Cron/);
});

test("a batch with one invalid record processes none of its records", async () => {
    const { handler, calls } = setup();
    await assert.rejects(
        handler(
            eventOf(sqsRecord(eventDriven()), sqsRecord("{not json", MESSAGE_ID_2)),
            lambdaContext,
        ),
        InvalidMessageError,
    );
    assert.equal(calls.length, 0);
});

test("a batch of valid records is processed in order", async () => {
    const { handler, calls } = setup();
    const second = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
    await handler(
        eventOf(sqsRecord(eventDriven(REQUEST_ID)), sqsRecord(eventDriven(second), MESSAGE_ID_2)),
        lambdaContext,
    );
    assert.deepEqual(
        calls.map((c) => c.requestId),
        [REQUEST_ID, second],
    );
});

test("a processing error is logged as a processing failure and rethrown unchanged", async () => {
    const boom = new Error("database is down");
    const { handler, calls, lines } = setup(async () => {
        throw boom;
    });
    await assert.rejects(handler(eventOf(sqsRecord(eventDriven())), lambdaContext), (err) => {
        assert.equal(err, boom);
        assert.ok(!(err instanceof InvalidMessageError));
        return true;
    });
    assert.equal(calls.length, 1);

    const error = lines.find((l) => l.level === "error");
    assert.equal(error.failureKind, "processing");
    assert.equal(error.requestId, REQUEST_ID);
    assert.equal(error.errorName, "Error");
    assert.ok(!("error" in error), "the error object is not logged");
    assert.doesNotMatch(JSON.stringify(lines), /database is down/, "its message is not logged either");
    assert.ok(!lines.some((l) => l.message === "Ingestion message processed"));
});

test("a processing error logs only its name, kind and code: never its message, stack or data values", async () => {
    const leaky = Object.assign(
        new Error('duplicate key value violates unique constraint "transaction_pkey" Detail: Key (transaction_id)=(abcdef01-LEAKY-ID) already exists. password=hunter2'),
        { name: "error", code: "23505", kind: "save" },
    );
    const { handler, lines } = setup(async () => {
        throw leaky;
    });
    await assert.rejects(handler(eventOf(sqsRecord(eventDriven())), lambdaContext), (err) => err === leaky, "still rethrown unchanged, so SQS retries");

    const error = lines.find((l) => l.message === "Ingestion processing failed");
    assert.equal(error.level, "error");
    assert.equal(error.failureKind, "processing");
    assert.deepEqual([error.errorName, error.errorKind, error.errorCode], ["error", "save", "23505"]);
    assert.doesNotMatch(JSON.stringify(lines), /LEAKY-ID|hunter2|duplicate key|transaction_pkey|handler\.js|at async/, "no message, constraint, value or stack");
});

test("a thrown value that is not an Error (a string, undefined) is logged safely and rethrown", async () => {
    for (const thrown of ["boom SECRET-TEXT", undefined, null]) {
        const { handler, lines } = setup(async () => {
            throw thrown;
        });
        await assert.rejects(handler(eventOf(sqsRecord(eventDriven())), lambdaContext), (err) => err === thrown);
        const error = lines.find((l) => l.message === "Ingestion processing failed");
        assert.equal(error.failureKind, "processing");
        assert.doesNotMatch(JSON.stringify(lines), /SECRET-TEXT/);
    }
});

test("a processing error stops the batch before later records run", async () => {
    let runs = 0;
    const { handler } = setup(async () => {
        runs += 1;
        throw new Error("fail");
    });
    await assert.rejects(
        handler(eventOf(sqsRecord(eventDriven()), sqsRecord(eventDriven(), MESSAGE_ID_2)), lambdaContext),
    );
    assert.equal(runs, 1);
});

test("an event without a Records array is rejected", async () => {
    for (const event of [undefined, null, {}, { Records: "x" }, { Records: null }]) {
        const { handler, calls, lines } = setup();
        await assert.rejects(handler(event, lambdaContext), InvalidMessageError);
        assert.equal(calls.length, 0);
        const error = lines.find((l) => l.level === "error");
        assert.equal(error.message, "Invalid SQS event");
        assert.equal(error.requestId, AWS_REQUEST_ID);
    }
});

test("an empty Records array is a no-op", async () => {
    const { handler, calls, lines } = setup();
    await handler(eventOf(), lambdaContext);
    assert.equal(calls.length, 0);
    assert.equal(lines.length, 0);
});

test("a record that is not an object is rejected, not crashed on", async () => {
    const { handler, calls } = setup();
    await assert.rejects(handler(eventOf(null), lambdaContext), InvalidMessageError);
    assert.equal(calls.length, 0);
});

test("the Lambda entry point exports a handler function", () => {
    const entry = require("../index");
    assert.equal(typeof entry.handler, "function");
});
