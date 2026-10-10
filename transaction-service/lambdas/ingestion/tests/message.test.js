"use strict";

/**
 * Unit tests for SQS trigger message validation (message.js).
 *
 * Verifies that valid EventDriven and Admin messages are parsed correctly,
 * missing optional fields are handled, and invalid message formats or
 * field values are rejected.
 *
 * Also checks that validation errors follow the team's shared AppError
 * structure and do not expose rejected values in error details.
 *
 * Tests run locally using sample SQS records without AWS services.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { AppError } = require("@crm/shared/errors");
const { parseMessage, InvalidMessageError } = require("../src/message");

const MESSAGE_ID = "5f9c1c52-3d6b-4d4e-9d52-6d9a2e0b7a11";
const REQUEST_ID = "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5c";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const record = (body, extra = {}) => ({
    messageId: MESSAGE_ID,
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...extra,
});

function invalidFields(rec) {
    try {
        parseMessage(rec);
    } catch (err) {
        assert.ok(err instanceof InvalidMessageError, `unexpected error: ${err}`);
        return err.details.map((d) => d.field);
    }
    assert.fail("expected the message to be rejected");
}

test("accepts a valid EventDriven message", () => {
    const result = parseMessage(
        record({ triggeredBy: "EventDriven", requestedBy: null, requestId: REQUEST_ID }),
    );
    assert.deepEqual(result, {
        triggeredBy: "EventDriven",
        requestedBy: null,
        requestId: REQUEST_ID,
    });
});

test("accepts a valid Admin message", () => {
    const result = parseMessage(
        record({ triggeredBy: "Admin", requestedBy: "user-123", requestId: REQUEST_ID }),
    );
    assert.deepEqual(result, {
        triggeredBy: "Admin",
        requestedBy: "user-123",
        requestId: REQUEST_ID,
    });
});

test("treats a missing requestedBy as null for EventDriven", () => {
    const result = parseMessage(record({ triggeredBy: "EventDriven", requestId: REQUEST_ID }));
    assert.equal(result.requestedBy, null);
});

test("accepts an upper-case UUID requestId", () => {
    const upper = REQUEST_ID.toUpperCase();
    const result = parseMessage(
        record({ triggeredBy: "EventDriven", requestedBy: null, requestId: upper }),
    );
    assert.equal(result.requestId, upper);
});

test("the nightly message has no requestId: falls back to the SQS messageId", () => {
    const result = parseMessage(record({ triggeredBy: "EventDriven", requestedBy: null }));
    assert.equal(result.requestId, MESSAGE_ID);
});

test("a null requestId also falls back to the messageId", () => {
    const result = parseMessage(
        record({ triggeredBy: "EventDriven", requestedBy: null, requestId: null }),
    );
    assert.equal(result.requestId, MESSAGE_ID);
});

test("generates a UUID when requestId and a UUID messageId are both unavailable", () => {
    const result = parseMessage(
        record({ triggeredBy: "EventDriven", requestedBy: null }, { messageId: "not-a-uuid" }),
    );
    assert.match(result.requestId, UUID);
});

test("ignores unknown fields", () => {
    const result = parseMessage(
        record({ triggeredBy: "EventDriven", requestedBy: null, requestId: REQUEST_ID, extra: "x" }),
    );
    assert.deepEqual(Object.keys(result).sort(), ["requestId", "requestedBy", "triggeredBy"]);
});

test("rejects malformed JSON", () => {
    for (const body of ["{not json", "", "{'triggeredBy': 'Admin'}"]) {
        assert.deepEqual(invalidFields(record(body)), ["body"], `body: ${body}`);
    }
});

test("rejects a body that is not a JSON object", () => {
    for (const body of ["[]", "null", "42", '"EventDriven"', "true"]) {
        assert.deepEqual(invalidFields(record(body)), ["body"], `body: ${body}`);
    }
});

test("rejects a record without a string body", () => {
    assert.deepEqual(invalidFields({ messageId: MESSAGE_ID }), ["body"]);
    assert.deepEqual(invalidFields({ messageId: MESSAGE_ID, body: { triggeredBy: "Admin" } }), ["body"]);
    assert.deepEqual(invalidFields(null), ["body"]);
    assert.deepEqual(invalidFields(undefined), ["body"]);
});

test("rejects an invalid triggeredBy", () => {
    for (const triggeredBy of [undefined, null, "Cron", "eventdriven", "ADMIN", "", 1, ["Admin"]]) {
        const fields = invalidFields(
            record({ triggeredBy, requestedBy: null, requestId: REQUEST_ID }),
        );
        assert.ok(fields.includes("triggeredBy"), `triggeredBy: ${JSON.stringify(triggeredBy)}`);
    }
});

test("rejects a requestedBy that is not a string or null", () => {
    for (const requestedBy of [123, true, {}, ["u1"]]) {
        const fields = invalidFields(
            record({ triggeredBy: "Admin", requestedBy, requestId: REQUEST_ID }),
        );
        assert.deepEqual(fields, ["requestedBy"], `requestedBy: ${JSON.stringify(requestedBy)}`);
    }
});

test("rejects an empty or blank requestedBy", () => {
    for (const requestedBy of ["", "   "]) {
        assert.deepEqual(
            invalidFields(record({ triggeredBy: "Admin", requestedBy, requestId: REQUEST_ID })),
            ["requestedBy"],
        );
    }
});

test("requires requestedBy for Admin messages", () => {
    assert.deepEqual(
        invalidFields(record({ triggeredBy: "Admin", requestedBy: null, requestId: REQUEST_ID })),
        ["requestedBy"],
    );
    assert.deepEqual(
        invalidFields(record({ triggeredBy: "Admin", requestId: REQUEST_ID })),
        ["requestedBy"],
    );
});

test("rejects a requestedBy on an EventDriven message", () => {
    assert.deepEqual(
        invalidFields(
            record({ triggeredBy: "EventDriven", requestedBy: "user-123", requestId: REQUEST_ID }),
        ),
        ["requestedBy"],
    );
});

test("rejects a requestId that is present but not a UUID", () => {
    for (const requestId of ["not-a-uuid", "", 123, {}, "0b6f3c5e-8a8f-4a35-9a39-0d1e2f3a4b5"]) {
        assert.deepEqual(
            invalidFields(record({ triggeredBy: "EventDriven", requestedBy: null, requestId })),
            ["requestId"],
            `requestId: ${JSON.stringify(requestId)}`,
        );
    }
});

test("reports every invalid field together", () => {
    const fields = invalidFields(record({ triggeredBy: "Cron", requestedBy: 5, requestId: "x" }));
    assert.deepEqual(fields.sort(), ["requestId", "requestedBy", "triggeredBy"]);
});

test("the error is a shared AppError with the VALIDATION_FAILED code", () => {
    assert.throws(
        () => parseMessage(record("{not json")),
        (err) =>
            err instanceof InvalidMessageError &&
            err instanceof AppError &&
            err.code === "VALIDATION_FAILED" &&
            err.status === 400 &&
            Array.isArray(err.details),
    );
});

test("error details never repeat the rejected values", () => {
    try {
        parseMessage(
            record({ triggeredBy: "TOP-SECRET-VALUE", requestedBy: 987654321, requestId: "LEAKY-ID" }),
        );
        assert.fail("expected the message to be rejected");
    } catch (err) {
        assert.doesNotMatch(JSON.stringify(err.details), /TOP-SECRET-VALUE|987654321|LEAKY-ID/);
    }
});
