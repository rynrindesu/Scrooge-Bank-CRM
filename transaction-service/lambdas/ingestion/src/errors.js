"use strict";

/**
 * Defines custom errors for SFTP retrieval, CSV file processing and account lookup.
 *
 * SftpError represents failures when connecting to, listing, or downloading
 * from SFTP. InvalidFileError represents unreadable or malformed CSV files.
 * 
 * AccountLookupError represents a misconfigured, unavailable or unintelligible
 * account lookup. StorageError represents a failure to stage a raw file in S3.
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

/**
 * Represents an error encountered while staging a raw transaction file in S3.
 *
 * Error kinds:
 * - config:       Required bucket configuration is missing, or the optional
 *                 S3 endpoint is invalid.
 * - invalid_name: The filename does not match the expected transaction CSV
 *                 format or contains an invalid date.
 * - upload:       The file could not be uploaded to S3 due to a storage,
 *                 permission, or connectivity issue.
 *
 * Provides a controlled error message while preserving the original error
 * in `cause` for debugging. Additional configuration details may be included
 * in `details`.
 */
class StorageError extends Error {
    constructor(kind, message, cause, details) {
        super(message);
        this.name = "StorageError";
        this.kind = kind;
        if (cause) this.cause = cause;
        if (details !== undefined) this.details = details;
    }
}

module.exports = { SftpError, InvalidFileError, AccountLookupError, StorageError };
