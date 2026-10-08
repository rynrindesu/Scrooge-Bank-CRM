"use strict";

/**
 * Processes a downloaded transaction CSV file before database ingestion.
 *
 * Called by ingest.js after downloading a file from SFTP. Uses checksum.js to
 * calculate its SHA-256 checksum, csv.js to parse its contents, and validate.js
 * to separate valid and rejected transactions.
 *
 * Returns the checksum, validation results, and any file-level error.
 * Database insertion and ingestion batch tracking are handled separately.
 */

const { sha256Hex } = require("./checksum");
const { parseTransactionCsv } = require("./csv");
const { validateRecords } = require("./validate");
const { InvalidFileError } = require("../errors");

/**
 * @param {Buffer} content
 * @param {{ fileDate: string, now: Date }} context  fileDate is the YYYY-MM-DD from the file name
 * @returns {{ checksum: string, fileError: InvalidFileError|null, recordsProcessed: number,
 *             accepted: object[], rejected: object[] }}
 *   An unreadable file (empty, bad encoding, malformed, wrong header) is reported in `fileError`
 *   rather than thrown, so the checksum is still available to record against it.
 */
function readTransactionFile(content, context) {
    const checksum = sha256Hex(content);
    try {
        const { rows } = parseTransactionCsv(content);
        return { checksum, fileError: null, ...validateRecords(rows, context) };
    } catch (err) {
        if (err instanceof InvalidFileError) {
            return { checksum, fileError: err, recordsProcessed: 0, accepted: [], rejected: [] };
        }
        throw err;
    }
}

module.exports = { readTransactionFile };
