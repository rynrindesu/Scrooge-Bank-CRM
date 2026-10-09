"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getContext } = require("@crm/shared");
const { createHandler, decodeS3Key } = require("../../src/handler");

function sqsEvent(body, receiveCount = "1") {
    return { Records: [{ body: JSON.stringify(body), attributes: { ApproximateReceiveCount: receiveCount } }] };
}

const s3Notification = (key, bucket = "crm-client-documents-local") => ({
    Records: [{ s3: { bucket: { name: bucket }, object: { key } } }],
});

test("unpacks the S3 event from the SQS message and calls runExtraction", async () => {
    const calls = [];
    const handler = createHandler(async (bucket, key, opts) => calls.push({ bucket, key, opts }));

    await handler(sqsEvent(s3Notification("onboarding/abc/front.jpg"), "2"), { awsRequestId: "req-1" });

    assert.deepEqual(calls, [
        { bucket: "crm-client-documents-local", key: "onboarding/abc/front.jpg", opts: { receiveCount: 2 } },
    ]);
});

test("URL-decodes the object key (S3 encodes spaces as +)", async () => {
    const calls = [];
    const handler = createHandler(async (bucket, key) => calls.push(key));

    await handler(sqsEvent(s3Notification("onboarding/abc/my+ID%28front%29.jpg")));

    assert.deepEqual(calls, ["onboarding/abc/my ID(front).jpg"]);
    assert.equal(decodeS3Key("a%2Bb+c"), "a+b c");
});

test("ignores s3:TestEvent", async () => {
    let called = false;
    const handler = createHandler(async () => {
        called = true;
    });
    await handler(sqsEvent({ Service: "Amazon S3", Event: "s3:TestEvent", Bucket: "b" }));
    assert.equal(called, false);
});

test("runs inside runWithContext with the Lambda request ID", async () => {
    let requestId;
    const handler = createHandler(async () => {
        requestId = getContext().requestId;
    });
    await handler(sqsEvent(s3Notification("onboarding/abc/front.jpg")), { awsRequestId: "req-42" });
    assert.equal(requestId, "req-42");
});

test("errors propagate so SQS retries the message", async () => {
    const handler = createHandler(async () => {
        throw Object.assign(new Error("simulated"), { name: "ThrottlingException" });
    });
    await assert.rejects(handler(sqsEvent(s3Notification("onboarding/abc/front.jpg"))), {
        name: "ThrottlingException",
    });
});
