"use strict";

/**
 * Tests scripts/local-worker.js, the local stand-in for the SQS-to-Lambda link. No queue, database or AWS is used:
 * the queue client and the handler runner are fakes. Checks:
 *   - only the two settings it needs are read from a .env file, and a queue that is not on this computer is refused
 *   - the SQS event it builds carries the received body, the message ID and the receive count
 *   - what happens after the handler: finished = delete, failed = retry, failed 3 times = drop (the DLQ), setup problem = stop
 *   - the message is deleted or hidden again through the right queue calls, and the event file is cleaned up
 * The real handler is covered by the Lambda's other tests, and the real local queue by running the worker by hand.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { readSettings, checkLocalQueue, eventFor, nextStep, processMessage, MAX_RECEIVES } = require("../scripts/local-worker");

const LOCAL_QUEUE = "http://127.0.0.1:9324/000000000000/crm-ingestion-queue";
const LOCAL_ENDPOINT = "http://127.0.0.1:9324";
const body = JSON.stringify({ triggeredBy: "Admin", requestedBy: "admin-1", requestId: "11111111-1111-4111-8111-111111111111" });
const message = (receiveCount = "1") => ({ MessageId: "m-1", ReceiptHandle: "rh-1", Body: body, Attributes: { ApproximateReceiveCount: receiveCount } });

test("only the queue settings are read from a .env file, ignoring comments and every other setting", () => {
    const text = [
        "# INGESTION_QUEUE_URL=http://commented.example/queue",
        "DB_PASSWORD=do-not-read-this",
        `INGESTION_QUEUE_URL=${LOCAL_QUEUE}`,
        `AWS_ENDPOINT_URL_SQS='${LOCAL_ENDPOINT}'`,
        "",
    ].join("\n");
    assert.deepEqual(readSettings(text), { INGESTION_QUEUE_URL: LOCAL_QUEUE, AWS_ENDPOINT_URL_SQS: LOCAL_ENDPOINT });
    assert.deepEqual(readSettings("DB_HOST=localhost"), {});
});

test("a queue on this computer is accepted, and anything else is refused", () => {
    assert.equal(checkLocalQueue({ queueUrl: LOCAL_QUEUE, endpoint: LOCAL_ENDPOINT }), null);
    assert.equal(checkLocalQueue({ queueUrl: "http://localhost:9324/0/q", endpoint: "http://localhost:9324" }), null);
    assert.match(checkLocalQueue({ queueUrl: undefined, endpoint: LOCAL_ENDPOINT }), /Set INGESTION_QUEUE_URL/);
    assert.match(checkLocalQueue({ queueUrl: LOCAL_QUEUE, endpoint: undefined }), /Set INGESTION_QUEUE_URL/);
    // The real queue in AWS must never be watched.
    assert.match(
        checkLocalQueue({ queueUrl: "https://sqs.ap-southeast-1.amazonaws.com/123456789012/crm-ingestion-queue", endpoint: LOCAL_ENDPOINT }),
        /INGESTION_QUEUE_URL is not on this computer/,
    );
    assert.match(checkLocalQueue({ queueUrl: LOCAL_QUEUE, endpoint: "https://sqs.ap-southeast-1.amazonaws.com" }), /AWS_ENDPOINT_URL_SQS is not on this computer/);
});

test("the event carries the received body, the message ID, and how many times it has been received", () => {
    const event = eventFor(message("2"), 2);
    assert.equal(event.Records.length, 1);
    const record = event.Records[0];
    assert.equal(record.body, body);
    assert.equal(record.messageId, "m-1");
    assert.equal(record.attributes.ApproximateReceiveCount, "2");
    assert.equal(record.eventSource, "aws:sqs");
});

test("after the handler: finished is deleted, a failure is retried until the third receive, a setup problem stops", () => {
    assert.equal(nextStep(0, 1), "delete");
    assert.equal(nextStep(1, 1), "retry");
    assert.equal(nextStep(1, MAX_RECEIVES - 1), "retry");
    assert.equal(nextStep(1, MAX_RECEIVES), "dead-letter");
    assert.equal(nextStep(2, 1), "stop");
    assert.equal(nextStep(2, MAX_RECEIVES), "stop", "a setup problem never drops the message");
});

/** A fake queue client that records the commands it is given, and a fake runner that reports a chosen exit code. */
function harness(exitCode) {
    const commands = [];
    const eventFiles = [];
    const sqs = { send: async (command) => { commands.push({ name: command.constructor.name, input: command.input }); } };
    const run = async (args) => {
        const file = args[args.indexOf("--event") + 1];
        eventFiles.push({ file, event: JSON.parse(fs.readFileSync(file, "utf8")) });
        return exitCode;
    };
    return { sqs, run, commands, eventFiles };
}

test("a finished run hands the handler the real event and deletes the message", async () => {
    const h = harness(0);
    const step = await processMessage(h.sqs, LOCAL_QUEUE, message(), { run: h.run, log: () => {} });
    assert.equal(step, "delete");
    assert.equal(h.eventFiles.length, 1);
    assert.equal(h.eventFiles[0].event.Records[0].body, body);
    assert.deepEqual(h.commands.map((c) => c.name), ["DeleteMessageCommand"]);
    assert.equal(h.commands[0].input.ReceiptHandle, "rh-1");
    assert.equal(fs.existsSync(h.eventFiles[0].file), false, "the temporary event file is removed");
});

test("a failed run keeps the message and makes it visible again soon, until the third try drops it", async () => {
    const first = harness(1);
    assert.equal(await processMessage(first.sqs, LOCAL_QUEUE, message("1"), { run: first.run, log: () => {} }), "retry");
    assert.deepEqual(first.commands.map((c) => c.name), ["ChangeMessageVisibilityCommand"]);
    assert.equal(first.commands[0].input.VisibilityTimeout, 10);

    const last = harness(1);
    assert.equal(await processMessage(last.sqs, LOCAL_QUEUE, message("3"), { run: last.run, log: () => {} }), "dead-letter");
    assert.deepEqual(last.commands.map((c) => c.name), ["DeleteMessageCommand"]);
});

test("a local setup problem leaves the message untouched, and the temporary file is still removed", async () => {
    const h = harness(2);
    assert.equal(await processMessage(h.sqs, LOCAL_QUEUE, message(), { run: h.run, log: () => {} }), "stop");
    assert.deepEqual(h.commands, [], "the queue is not touched");
    assert.equal(fs.existsSync(h.eventFiles[0].file), false);
});
