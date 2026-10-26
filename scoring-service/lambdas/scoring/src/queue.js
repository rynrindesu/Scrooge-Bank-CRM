"use strict";

/**
 * Queues one message per page of a run on crm-scoring-queue (SCORING_QUEUE_URL), so pages are
 * scored in parallel and a failed page is retried on its own (IDT-74).
 */

const { SQSClient, SendMessageBatchCommand } = require("@aws-sdk/client-sqs");

const SQS_BATCH = 10; // SendMessageBatch's limit

function createPageQueue({ queueUrl = process.env.SCORING_QUEUE_URL, client } = {}) {
    if (!queueUrl) throw new Error("SCORING_QUEUE_URL is not set");
    const sqs = client || new SQSClient({});

    /** Sends { type: "page", runId, page, requestId } for each page number. */
    return async function sendPages(runId, pages, { requestId } = {}) {
        for (let i = 0; i < pages.length; i += SQS_BATCH) {
            const entries = pages.slice(i, i + SQS_BATCH).map((page) => ({
                Id: `page-${page}`,
                MessageBody: JSON.stringify({ type: "page", runId, page, ...(requestId ? { requestId } : {}) }),
            }));
            const result = await sqs.send(new SendMessageBatchCommand({ QueueUrl: queueUrl, Entries: entries }));
            if (result.Failed && result.Failed.length > 0) {
                // Throwing makes SQS redeliver the run message; pages already queued are scored once.
                throw new Error(`Could not queue ${result.Failed.length} scoring page(s)`);
            }
        }
    };
}

module.exports = { createPageQueue, SQS_BATCH };
