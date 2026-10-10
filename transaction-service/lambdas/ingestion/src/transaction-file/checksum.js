"use strict";

/**
 * SHA-256 checksum of a downloaded transaction file.
 *
 * The checksum identifies a file by its exact bytes. It is used to detect a file that has
 * already been ingested, so it must not be affected by parsing or validation.
 */

const { createHash } = require("node:crypto");

/** SHA-256 of the file's exact bytes, as 64 lowercase hex characters. Used to skip re-ingesting a file. */
function sha256Hex(content) {
    return createHash("sha256").update(content).digest("hex");
}

module.exports = { sha256Hex };
