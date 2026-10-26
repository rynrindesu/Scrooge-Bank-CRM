"use strict";

/**
 * LOCAL DEVELOPMENT ONLY. A stand-in for the link between the SQS queue and the Lambda (in AWS, the "event source
 * mapping"), so a message put on a LOCAL queue runs the real ingestion without typing a command.
 *
 *   npm run worker:local --workspace @crm/ingestion
 *
 * It watches the queue named by INGESTION_QUEUE_URL (and AWS_ENDPOINT_URL_SQS), read from the environment or from
 * transaction-service/.env (the same two settings the API uses). For each message it builds the same kind of SQS event
 * AWS would and runs the real handler through scripts/invoke-local.js, then does what SQS does with the outcome:
 *
 *   handler finished           the message is deleted
 *   handler threw (exit 1)     the message comes back after a short wait, and after 3 receives it is dropped, like the
 *                              queue's move to the dead-letter queue (a local queue has none)
 *   local setup problem (2)    the worker stops and keeps the message, so nothing is lost
 *
 * One message at a time, like the Lambda's concurrency limit of 1. Safety: it only talks to a queue on this computer,
 * with dummy credentials, so it can never pick up a message from the real queue in AWS. The ingestion itself still has
 * invoke-local's own checks (database, S3 and SFTP must be local).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { main: invokeLocal, buildEvent } = require("./invoke-local");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_SETTINGS_FILE = path.resolve(ROOT, "../../.env"); // transaction-service/.env
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SETTING_NAMES = ["INGESTION_QUEUE_URL", "AWS_ENDPOINT_URL_SQS"];

const MAX_RECEIVES = 3; // the real queue's redrive policy: after 3 failed receives a message goes to the DLQ
const RETRY_DELAY_SECONDS = 10; // locally a failed message is tried again soon, not after the real hour
const RUN_TIMEOUT_SECONDS = 300; // the message stays hidden this long while a run is in progress
const POLL_SECONDS = 5;

/** Reads only the settings this worker needs from the text of a .env file. Comments and other settings are ignored. */
function readSettings(text) {
    const found = {};
    for (const line of String(text).split(/\r?\n/)) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (!match || !SETTING_NAMES.includes(match[1])) continue;
        found[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
    return found;
}

function hostOf(value) {
    try {
        return new URL(value).hostname;
    } catch {
        return null;
    }
}

/** The worker only ever works with a queue on this computer. Returns a problem text, or null when all is well. */
function checkLocalQueue({ queueUrl, endpoint }) {
    if (!queueUrl || !endpoint) {
        return "Set INGESTION_QUEUE_URL and AWS_ENDPOINT_URL_SQS (a local queue such as ElasticMQ) in transaction-service/.env first.";
    }
    for (const [name, value] of [["INGESTION_QUEUE_URL", queueUrl], ["AWS_ENDPOINT_URL_SQS", endpoint]]) {
        if (!LOCAL_HOSTS.has(hostOf(value))) {
            return `${name} is not on this computer. This worker never watches a queue in AWS.`;
        }
    }
    return null;
}

/** The SQS event AWS would hand to the Lambda for one received message. */
function eventFor(message, receiveCount) {
    const event = buildEvent({}, { messageId: message.MessageId }); // the body is replaced with the real one just below
    const record = event.Records[0];
    record.body = message.Body;
    record.receiptHandle = message.ReceiptHandle;
    record.attributes.ApproximateReceiveCount = String(receiveCount);
    return event;
}

/** What SQS does after the handler ends: 'delete', 'retry', 'dead-letter' (dropped after the last try) or 'stop'. */
function nextStep(exitCode, receiveCount) {
    if (exitCode === 0) return "delete";
    if (exitCode === 2) return "stop";
    return receiveCount >= MAX_RECEIVES ? "dead-letter" : "retry";
}

async function processMessage(sqs, queueUrl, message, { run = invokeLocal, log = console.log } = {}) {
    const receiveCount = Number(message.Attributes?.ApproximateReceiveCount || 1);
    const file = path.join(os.tmpdir(), `crm-local-worker-${randomUUID()}.json`);
    fs.writeFileSync(file, JSON.stringify(eventFor(message, receiveCount)));
    let code;
    try {
        log(`\n=== Message ${message.MessageId} received (attempt ${receiveCount} of ${MAX_RECEIVES}) ===`);
        code = await run(["--event", file]);
    } finally {
        fs.rmSync(file, { force: true });
    }
    const step = nextStep(code, receiveCount);
    const { DeleteMessageCommand, ChangeMessageVisibilityCommand } = require("@aws-sdk/client-sqs");
    if (step === "delete") {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }));
        log("=== Run finished, message deleted ===");
    } else if (step === "dead-letter") {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }));
        log("=== Failed 3 times: the real queue would move this message to the dead-letter queue. Dropped here. ===");
    } else if (step === "retry") {
        await sqs.send(new ChangeMessageVisibilityCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle, VisibilityTimeout: RETRY_DELAY_SECONDS }));
        log(`=== The handler failed: the message will be tried again in ${RETRY_DELAY_SECONDS} seconds ===`);
    }
    return step;
}

async function main(argv = process.argv.slice(2), { log = console.log, errorLog = console.error } = {}) {
    const fileIndex = argv.indexOf("--env-file");
    const settingsFile = fileIndex >= 0 ? path.resolve(argv[fileIndex + 1] || "") : DEFAULT_SETTINGS_FILE;
    const fromFile = fs.existsSync(settingsFile) ? readSettings(fs.readFileSync(settingsFile, "utf8")) : {};
    const queueUrl = process.env.INGESTION_QUEUE_URL || fromFile.INGESTION_QUEUE_URL;
    const endpoint = process.env.AWS_ENDPOINT_URL_SQS || fromFile.AWS_ENDPOINT_URL_SQS;

    const problem = checkLocalQueue({ queueUrl, endpoint });
    if (problem) {
        errorLog(problem);
        return 2;
    }

    const { SQSClient, ReceiveMessageCommand } = require("@aws-sdk/client-sqs");
    const sqs = new SQSClient({ region: "ap-southeast-1", endpoint, credentials: { accessKeyId: "local", secretAccessKey: "local" } });
    let stopping = false;
    process.once("SIGINT", () => { stopping = true; log("\nStopping after the current message…"); });
    log(`Local worker watching ${queueUrl}\nPress Ctrl+C to stop.`);

    while (!stopping) {
        let received;
        try {
            received = await sqs.send(new ReceiveMessageCommand({
                QueueUrl: queueUrl, MaxNumberOfMessages: 1, WaitTimeSeconds: POLL_SECONDS,
                VisibilityTimeout: RUN_TIMEOUT_SECONDS, AttributeNames: ["All"],
            }));
        } catch (err) {
            errorLog(`Cannot reach the local queue (${err.name}). Is it running? Trying again in 5 seconds.`);
            await new Promise((resolve) => setTimeout(resolve, 5000));
            continue;
        }
        const message = received.Messages && received.Messages[0];
        if (!message) continue;
        const step = await processMessage(sqs, queueUrl, message, { log });
        if (step === "stop") {
            errorLog("Stopping: the local setup is not ready (see the messages above). The message was left on the queue.");
            return 2;
        }
    }
    return 0;
}

if (require.main === module) {
    main().then((code) => process.exit(code));
}

module.exports = { main, processMessage, readSettings, checkLocalQueue, eventFor, nextStep, MAX_RECEIVES };
