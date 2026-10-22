"use strict";

/**
 * Handles SFTP access to the mock core-banking server.
 *
 * Called by ingest.js to retrieve SFTP credentials using @crm/shared,
 * connect to the server, list transaction CSV files from /outbound,
 * and download their contents.
 *
 * Uses files.js to filter and sort valid transaction filenames.
 * Downloaded files are passed to the transaction-file module for checksum
 * calculation, CSV parsing, and validation.
 *
 * SFTP failures are logged with technical details for debugging and
 * wrapped in SftpError with safe messages for error handling.
 * Failed connections are also cleaned up to avoid leaving them open.
 *
 * Credentials are retrieved from the crm/sftp secret, containing
 * host, port, username, and password.
 */

const SftpClient = require("ssh2-sftp-client");
const { getSecret, requireEnv } = require("@crm/shared/config");
const { SftpError } = require("../errors");
const { selectTransactionFiles, selectUnsupportedFiles } = require("./files");
const { logger: defaultLogger } = require("../logger");

// Where the mock server puts the files (files are in /outbound/).
const REMOTE_DIR = "/outbound";
const CONNECT_TIMEOUT_MS = 15000;
const MAX_LOGGED_MESSAGE_LENGTH = 300;

// -------------------------------------------------------------------------------------------
// Logging helpers
// -------------------------------------------------------------------------------------------

/** Name, code and message of an underlying error, with known secret values scrubbed from the message. */
function describeCause(cause, secrets = []) {
    if (cause === undefined || cause === null) return {};
    let message = typeof cause.message === "string" ? cause.message : String(cause);
    for (const secret of secrets) {
        if (secret) message = message.split(secret).join("[REDACTED]");
    }
    return {
        causeName: cause.name,
        causeCode: cause.code,
        causeMessage: message.slice(0, MAX_LOGGED_MESSAGE_LENGTH),
    };
}

/** Log a failure with its technical detail, and return the SftpError (safe text only) to throw. */
function failure(logger, { kind, message, logMessage, cause, secrets, details }) {
    logger.error(logMessage, { kind, ...details, ...describeCause(cause, secrets) });
    return new SftpError(kind, message, cause);
}

/**
 * A coarse reason for a failed connection, so logs can be filtered and alerted on without parsing
 * text. ssh2-sftp-client re-wraps the underlying errors, so this reads both the code and the message.
 */
function classifyConnectFailure(cause) {
    const code = (cause && cause.code) || "";
    const message = (cause && cause.message) || "";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN" || /ENOTFOUND|EAI_AGAIN/.test(message)) return "host_not_found";
    if (code === "ECONNREFUSED" || /ECONNREFUSED/.test(message)) return "connection_refused";
    if (code === "ETIMEDOUT" || /ETIMEDOUT|timed out/i.test(message)) return "timeout";
    if (/authentication methods failed/i.test(message)) return "authentication_failed";
    if (/subsystem/i.test(message)) return "sftp_subsystem_unavailable";
    return "unknown";
}

// -------------------------------------------------------------------------------------------
// Credentials
// -------------------------------------------------------------------------------------------

const isText = (value) => typeof value === "string" && value.trim() !== "";

/** Names of the secret's fields that are missing or malformed (names only, never values). */
function invalidSecretFields(secret) {
    if (!secret || typeof secret !== "object" || Array.isArray(secret)) return ["secret"];
    const invalid = [];
    if (!isText(secret.host)) invalid.push("host");
    const port = Number(secret.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) invalid.push("port");
    if (!isText(secret.username)) invalid.push("username");
    if (!isText(secret.password)) invalid.push("password");
    return invalid;
}

/**
 * Read and check the crm/sftp secret.
 * @returns {Promise<{ host: string, port: number, username: string, password: string }>}
 */
async function getSftpCredentials({ logger = defaultLogger } = {}) {
    const secretRef = requireEnv("SFTP_SECRET_ARN");

    let secret;
    try {
        secret = await getSecret(secretRef);
    } catch (cause) {
        throw failure(logger, {
            kind: "credentials",
            message: "Could not load the SFTP credentials",
            logMessage: "SFTP credentials could not be loaded",
            cause,
        });
    }

    const invalidFields = invalidSecretFields(secret);
    if (invalidFields.length > 0) {
        // The secret's contents are never put in the message or the log, only the field names.
        throw failure(logger, {
            kind: "credentials",
            message: "The SFTP credentials are missing a required field or are malformed",
            logMessage: "SFTP credentials are invalid",
            details: { invalidFields },
        });
    }

    return {
        host: secret.host,
        port: Number(secret.port),
        username: secret.username,
        password: secret.password,
    };
}

// -------------------------------------------------------------------------------------------
// Connection
// -------------------------------------------------------------------------------------------

/**
 * Drop a connection that is half-established or that failed to close. When SSH login works but the
 * SFTP subsystem then fails, ssh2 leaves the authenticated connection open, and ssh2-sftp-client's
 * own end() does nothing because no SFTP session exists. So go to the ssh2 client underneath.
 * `client.client` is an internal property of ssh2-sftp-client, so its absence is tolerated.
 */
function abandonConnection(client, logger) {
    const raw = client && client.client;
    if (!raw || typeof raw.destroy !== "function") {
        logger.warn("Could not release the SFTP connection: the library's internal client is not available");
        return;
    }
    try {
        raw.destroy();
    } catch (err) {
        logger.warn("Releasing the SFTP connection failed", {
            errorName: err && err.name,
            code: err && err.code,
        });
    }
}

/**
 * Connect and return a small interface over the connection. `Client` and `logger` can be replaced in tests.
 *
 * @returns {Promise<{
 *   listFiles: () => Promise<Array<{ name: string, fileDate: string }>>,
 *   listUnsupportedFiles: () => Promise<Array<{ name: string }>>,
 *   download: (file: { name: string }) => Promise<Buffer>,
 *   close: () => Promise<void> }>}
 */
async function connectSftp(credentials, { Client = SftpClient, logger = defaultLogger } = {}) {
    const client = new Client();
    const secrets = [credentials.password];

    try {
        await client.connect({
            host: credentials.host,
            port: credentials.port,
            username: credentials.username,
            password: credentials.password,
            readyTimeout: CONNECT_TIMEOUT_MS,
        });
    } catch (cause) {
        abandonConnection(client, logger);
        throw failure(logger, {
            kind: "connect",
            message: "Could not connect to the SFTP server",
            logMessage: "SFTP connection failed",
            cause,
            secrets,
            details: {
                reason: classifyConnectFailure(cause),
                host: credentials.host,
                port: credentials.port,
            },
        });
    }
    logger.info("SFTP connected");

    return {
        /** Transaction files in the outbound folder, oldest first. */
        async listFiles() {
            let entries;
            try {
                entries = await client.list(REMOTE_DIR);
            } catch (cause) {
                throw failure(logger, {
                    kind: "list",
                    message: "Could not list files on the SFTP server",
                    logMessage: "SFTP file listing failed",
                    cause,
                    secrets,
                    details: { directory: REMOTE_DIR },
                });
            }
            return selectTransactionFiles(entries);
        },

        /** Regular files in the outbound folder that are not transaction files (wrong name or format), by name. */
        async listUnsupportedFiles() {
            let entries;
            try {
                entries = await client.list(REMOTE_DIR);
            } catch (cause) {
                throw failure(logger, {
                    kind: "list",
                    message: "Could not list files on the SFTP server",
                    logMessage: "SFTP file listing failed",
                    cause,
                    secrets,
                    details: { directory: REMOTE_DIR },
                });
            }
            return selectUnsupportedFiles(entries);
        },

        /** Downloads the CSV and returns its contents as a Buffer (raw bytes).
         * Those bytes are passed to the transaction-file module for checksum calculation, parsing and validation. */
        async download(file) {
            const failed = (cause, details) =>
                failure(logger, {
                    kind: "download",
                    message: "Could not download a file from the SFTP server",
                    logMessage: "SFTP file download failed",
                    cause,
                    secrets,
                    details: { fileName: file.name, ...details },
                });

            let content;
            try {
                // Without a destination, get() resolves with the file's contents as a Buffer.
                content = await client.get(`${REMOTE_DIR}/${file.name}`);
            } catch (cause) {
                throw failed(cause);
            }
            if (!Buffer.isBuffer(content)) throw failed(undefined, { receivedType: typeof content });
            return content;
        },

        /** Close the connection, happens even when processing fails. Never throws: a failed close must not hide the real result. */
        async close() {
            try {
                await client.end();
            } catch (err) {
                // Only the error's name and code: its message is rarely useful here.
                logger.warn("Closing the SFTP connection failed", {
                    errorName: err && err.name,
                    code: err && err.code,
                });
                abandonConnection(client, logger);
            }
        },
    };
}

module.exports = { getSftpCredentials, connectSftp, REMOTE_DIR };
