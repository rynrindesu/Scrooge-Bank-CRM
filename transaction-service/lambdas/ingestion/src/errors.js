"use strict";

/**
 * Defines custom errors for SFTP retrieval and CSV file processing.
 *
 * SftpError represents failures when connecting to, listing, or downloading
 * from SFTP. InvalidFileError represents unreadable or malformed CSV files.
 *
 * These errors allow ingest.js and the transaction-file module to handle different
 * failures appropriately. Safe error messages can later be stored in
 * ingestion_batch, while technical causes are retained for debugging.
 */

/** SFTP is unavailable or misconfigured. kind: credentials | connect | list | download */
class SftpError extends Error {
    constructor(kind, message, cause) {
        super(message);
        this.name = "SftpError";
        this.kind = kind;
        if (cause) this.cause = cause;
    }
}

/** The file cannot be read as a transaction file. kind: empty | encoding | malformed | header */
class InvalidFileError extends Error {
    constructor(kind, message, cause) {
        super(message);
        this.name = "InvalidFileError";
        this.kind = kind;
        if (cause) this.cause = cause;
    }
}

module.exports = { SftpError, InvalidFileError };
