"use strict";

/**
 * Defines custom errors for SFTP retrieval, CSV file processing and account lookup.
 *
 * SftpError represents failures when connecting to, listing, or downloading
 * from SFTP. InvalidFileError represents unreadable or malformed CSV files.
 * 
 * AccountLookupError represents a misconfigured, unavailable or unintelligible
 * account lookup.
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

/**
 * Account lookup failure.
 *
 * kind:
 * - config: Missing or invalid lookup settings or fixture.
 * - unavailable: Client Service request failed in API mode.
 * - invalid_response: Client Service returned unexpected data in API mode.
 *
 * details contains validation problems without account or client values.
 * cause keeps the original error for debugging.
 */
class AccountLookupError extends Error {
    constructor(kind, message, cause, details) {
        super(message);
        this.name = "AccountLookupError";
        this.kind = kind;
        if (cause) this.cause = cause;
        if (details !== undefined) this.details = details;
    }
}

module.exports = { SftpError, InvalidFileError, AccountLookupError };
