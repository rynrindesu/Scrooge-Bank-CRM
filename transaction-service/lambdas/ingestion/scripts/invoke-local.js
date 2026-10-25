"use strict";

/**
 * Runs the ingestion Lambda locally without deploying it to AWS.
 *
 * Commands:
 *   npm run invoke:local --workspace @crm/ingestion
 *   npm run invoke:bundle --workspace @crm/ingestion
 *
 * Options:
 *   --bundle          Run dist/index.js instead of the source code
 *   --dist <folder>   Use a different bundle folder (requires --bundle)
 *   --event <file>    Use an SQS event from a JSON file
 *   --admin <userId>  Simulate an Admin-triggered ingestion
 *   --env-file <file> Load settings from a specific file (default: .env)
 *   --allow-remote    Allow connections to remote services
 *   --help            Show available options
 *
 * By default, the script simulates a scheduled SQS event.
 *
 * IMPORTANT: This runs the real ingestion logic and can write to
 * PostgreSQL and S3. To prevent accidental changes to shared resources,
 * remote connections are blocked unless --allow-remote is provided.
 */

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { randomUUID } = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const REGION = "ap-southeast-1";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// Default message for a scheduled ingestion.
const SCHEDULED_MESSAGE = Object.freeze({
    triggeredBy: "EventDriven",
    requestedBy: null,
});

const USAGE = `Usage: node scripts/invoke-local.js [--bundle] [--dist <folder>] [--event <file> | --admin <userId>]
                                   [--env-file <file>] [--allow-remote]`;

/**
 * Reads and validates command-line options.
 */
function parseCliArgs(argv) {
    const { values } = parseArgs({
        args: argv,
        options: {
            bundle: { type: "boolean", default: false },
            dist: { type: "string" },
            event: { type: "string" },
            admin: { type: "string" },
            "env-file": { type: "string" },
            "allow-remote": { type: "boolean", default: false },
            help: { type: "boolean", default: false },
        },
        allowPositionals: false,
    });

    if (values.event && values.admin) {
        throw new Error("Use either --event or --admin, not both");
    }

    if (values.dist && !values.bundle) {
        throw new Error("--dist only makes sense together with --bundle");
    }

    if (values.admin !== undefined && values.admin.trim() === "") {
        throw new Error("--admin needs a user ID");
    }

    return {
        bundle: values.bundle,
        dist: values.dist,
        event: values.event,
        admin: values.admin,
        envFile: values["env-file"],
        allowRemote: values["allow-remote"],
        help: values.help,
    };
}

/**
 * Creates an event with the same structure as an SQS-triggered Lambda event.
 * Each event contains one message.
 */
function buildEvent(message, { messageId = randomUUID(), region = REGION } = {}) {
    return {
        Records: [
            {
                messageId,
                receiptHandle: "local-invocation",
                body: JSON.stringify(message),
                attributes: {
                    ApproximateReceiveCount: "1",
                    SentTimestamp: String(Date.now()),
                    SenderId: "local-invocation",
                    ApproximateFirstReceiveTimestamp: String(Date.now()),
                },
                messageAttributes: {},
                md5OfBody: "",
                eventSource: "aws:sqs",
                eventSourceARN: `arn:aws:sqs:${region}:000000000000:crm-ingestion-queue`,
                awsRegion: region,
            },
        ],
    };
}

/**
 * Chooses the event to send to the Lambda.
 *
 * - --event: Read an event from a JSON file
 * - --admin: Create an Admin-triggered event
 * - Default: Create a scheduled ingestion event
 */
function eventFromArgs(args, read = (file) => fs.readFileSync(file, "utf8")) {
    if (args.event) {
        let event;

        try {
            event = JSON.parse(read(path.resolve(args.event)));
        } catch (err) {
            throw new Error(
                `Cannot read the event file ${args.event}: ${err.message}`,
            );
        }

        return event;
    }

    if (args.admin) {
        return buildEvent({
            triggeredBy: "Admin",
            requestedBy: args.admin.trim(),
            requestId: randomUUID(),
        });
    }

    return buildEvent(SCHEDULED_MESSAGE);
}

/**
 * Loads environment variables from a settings file.
 *
 * Existing environment variables take priority over values in the file.
 * A missing default .env is allowed, but a missing explicitly
 * specified file causes an error.
 */
function loadEnvFile(
    file,
    {
        explicit,
        load = (f) => process.loadEnvFile(f),
        exists = fs.existsSync,
    } = {},
) {
    const resolved = path.resolve(file);

    if (!exists(resolved)) {
        if (explicit) {
            throw new Error(`Settings file not found: ${file}`);
        }

        return { loaded: false, file: resolved };
    }

    load(resolved);

    return { loaded: true, file: resolved };
}

/**
 * Extracts the hostname from a URL or returns the given hostname.
 */
function hostOf(value) {
    if (typeof value !== "string" || value.trim() === "") {
        return null;
    }

    try {
        return new URL(value).hostname;
    } catch {
        return value.trim();
    }
}

/**
 * Checks which services the Lambda would connect to.
 *
 * By default, database, SFTP, and S3 connections must be local.
 * Remote services are reported so the script can block them
 * unless --allow-remote is provided.
 *
 * Only hostnames are returned, not passwords or secret values.
 */
function checkTargets(env) {
    const targets = [];
    const remote = [];

    const note = (label, host, isLocal) => {
        targets.push(`${label}: ${host}`);

        if (!isLocal) {
            remote.push(`${label} (${host})`);
        }
    };

    // Check the database host.
    const dbHost = (env.DB_HOST || "").trim();
    note(
        "database",
        dbHost || "(DB_HOST not set)",
        LOCAL_HOSTS.has(dbHost),
    );

    // Check whether AWS Secrets Manager would be used.
    for (const [label, variable] of [
        ["database secret", "DB_SECRET_ARN"],
        ["SFTP secret", "SFTP_SECRET_ARN"],
    ]) {
        const value = (env[variable] || "").trim();

        if (value !== "" && !value.startsWith("local:")) {
            note(label, "AWS Secrets Manager", false);
        }
    }

    // Check the SFTP host when using a local secret.
    const sftpArn = (env.SFTP_SECRET_ARN || "").trim();

    if (sftpArn.startsWith("local:")) {
        let sftpHost = "(unreadable SFTP_SECRET_JSON)";

        try {
            sftpHost = JSON.parse(
                env[sftpArn.slice("local:".length)],
            ).host;
        } catch {
            // An unreadable SFTP configuration is treated as non-local.
        }

        note("SFTP server", sftpHost, LOCAL_HOSTS.has(sftpHost));
    }

    // Check the S3 endpoint. Without a local endpoint, AWS S3 may be used.
    const endpoint = (env.S3_ENDPOINT || "").trim();

    if (endpoint === "") {
        note("S3", "Amazon S3 (S3_ENDPOINT is not set)", false);
    } else {
        note("S3", endpoint, LOCAL_HOSTS.has(hostOf(endpoint)));
    }

    // API-based account lookup connects to client-service, and to the token endpoint that signs its calls.
    // Both count as local only when they are on this computer (see tests/account-lookup for local stand-ins).
    if (
        (env.ACCOUNT_LOOKUP_MODE || "").trim().toLowerCase() === "api"
    ) {
        const lookupHost = hostOf(env.CLIENT_SERVICE_URL);
        note("account lookup", lookupHost || "client-service", LOCAL_HOSTS.has(lookupHost));

        const tokenHost = hostOf(env.COGNITO_TOKEN_URL);
        if (tokenHost) note("token endpoint", tokenHost, LOCAL_HOSTS.has(tokenHost));
    }

    return { targets, remote };
}

/**
 * Formats an error name and code for logging.
 */
function describeError(err) {
    return err && err.name
        ? `${err.name}${err.code ? ` (${err.code})` : ""}`
        : "an unknown error";
}

/**
 * Prepares the local invocation and runs the Lambda handler.
 *
 * Dependencies can be replaced in tests so they do not need
 * to load a real .env file or execute the actual Lambda.
 *
 * Returns:
 * - 0: Successful invocation or help displayed
 * - 1: Lambda handler failed
 * - 2: Invalid options or local setup
 */
async function main(
    argv = process.argv.slice(2),
    {
        env = process.env,
        log = console.log,
        errorLog = console.error,
        loadEnv = loadEnvFile,
        loadEntry = require,
        exists = fs.existsSync,
    } = {},
) {
    let args;

    // Validate the command-line options.
    try {
        args = parseCliArgs(argv);
    } catch (err) {
        errorLog(`${err.message}\n${USAGE}`);
        return 2;
    }

    if (args.help) {
        log(USAGE);
        return 0;
    }

    let entry;
    let event;

    // Load configuration and prepare the Lambda invocation.
    try {
        const loaded = loadEnv(
            args.envFile || ".env",
            { explicit: Boolean(args.envFile) },
        );

        log(
            loaded.loaded
                ? `Loaded settings from ${loaded.file}`
                : "No .env file found; using the settings already in the environment",
        );

        // Show the connection targets and block remote resources by default.
        const { targets, remote } = checkTargets(env);

        log(`This run will use:\n  ${targets.join("\n  ")}`);

        if (remote.length > 0 && !args.allowRemote) {
            errorLog(
                `Refusing to run: these are not on this computer: ${remote.join("; ")}.\n` +
                    "Point the settings at the local containers (see .env.example), or pass --allow-remote if you really mean it.",
            );

            return 2;
        }

        // Choose between the source handler and the bundled handler.
        entry = args.bundle
            ? path.resolve(
                  args.dist || path.join(ROOT, "dist"),
                  "index.js",
              )
            : path.join(ROOT, "index.js");

        if (!exists(entry)) {
            errorLog(
                `${entry} does not exist${args.bundle ? ". Build it first: npm run build --workspace @crm/ingestion" : ""}`,
            );

            return 2;
        }

        // Load the selected SQS event.
        event = eventFromArgs(args);
    } catch (err) {
        errorLog(err.message);
        return 2;
    }

    log(
        `Invoking ${args.bundle ? "the bundle" : "the source code"} (${path.relative(process.cwd(), entry) || entry})`,
    );

    // Call the real Lambda handler with the selected event.
    try {
        const { handler } = loadEntry(entry);

        // Provide a basic Lambda context for local testing.
        const context = {
            awsRequestId: randomUUID(),
            functionName: "crm-ingestion-local",
            getRemainingTimeInMillis: () => 5 * 60 * 1000,
        };

        await handler(event, context);

        log(
            "Handler finished without throwing: SQS would treat the message as processed.",
        );

        return 0;
    } catch (err) {
        errorLog(
            `Handler threw ${describeError(err)}: SQS would retry the message and, after 3 failures, send it to the dead-letter queue.`,
        );

        return 1;
    }
}

// Run the script when executed directly.
if (require.main === module) {
    main().then((code) => {
        // Database connections may keep Node running, so exit after logging.
        process.stdout.write("", () => process.exit(code));
    });
}

// Export functions so they can be tested independently.
module.exports = {
    main,
    parseCliArgs,
    buildEvent,
    eventFromArgs,
    loadEnvFile,
    checkTargets,
    SCHEDULED_MESSAGE,
};
