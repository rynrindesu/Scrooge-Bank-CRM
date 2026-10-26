"use strict";

/**
 * Repeatable IDs (UUID v5, RFC 4122). The same input always gives the same UUID, so a message
 * that SQS delivers twice produces the same run instead of two.
 */

const { createHash } = require("node:crypto");

// RFC 4122's URL namespace. Fixed forever: changing it would change every ID.
const NAMESPACE = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";

function uuidV5(name, namespace = NAMESPACE) {
    const hash = createHash("sha1")
        .update(Buffer.from(namespace.replace(/-/g, ""), "hex"))
        .update(name)
        .digest();
    hash[6] = (hash[6] & 0x0f) | 0x50;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    const hex = hash.subarray(0, 16).toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The run started by one trigger message. SQS keeps a message's id across redeliveries. */
function runIdFor(messageId) {
    return uuidV5(`scoring-run-${messageId}`);
}

module.exports = { uuidV5, runIdFor, NAMESPACE };
