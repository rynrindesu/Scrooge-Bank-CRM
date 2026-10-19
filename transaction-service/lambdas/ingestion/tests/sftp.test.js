"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resetConfigForTests } = require("@crm/shared/config");
const { createLogger } = require("@crm/shared/logging");
const { getSftpCredentials, connectSftp, REMOTE_DIR } = require("../src/sftp");
const { SftpError } = require("../src/errors");

const PASSWORD = "pa55-w0rd-MARKER";
const SECRET = { host: "sftp.internal.example", port: 22, username: "crmfeed", password: PASSWORD };


/** A logger whose output is captured, so tests can inspect (and silence) it. */
function capture() {
    const lines = [];
    const logger = createLogger({ service: "test", write: (line) => lines.push(JSON.parse(line)) });
    return { logger, lines };
}
const logged = (lines, message) => lines.filter((l) => l.message === message);

/** Point SFTP_SECRET_ARN at a local secret, the same mechanism .env uses. */
function useLocalSecret(value) {
    resetConfigForTests();
    process.env.SFTP_SECRET_ARN = "local:SFTP_SECRET_JSON";
    if (value === undefined) delete process.env.SFTP_SECRET_JSON;
    else process.env.SFTP_SECRET_JSON = typeof value === "string" ? value : JSON.stringify(value);
}

test.afterEach(() => {
    resetConfigForTests();
    delete process.env.SFTP_SECRET_ARN;
    delete process.env.SFTP_SECRET_JSON;
});

async function credentialError(secret) {
    useLocalSecret(secret);
    const { logger, lines } = capture();
    try {
        await getSftpCredentials({ logger });
    } catch (err) {
        return { err, lines };
    }
    assert.fail("expected the credentials to be rejected");
}

// ---------------------------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------------------------

test("reads host, port, username and password from the secret", async () => {
    useLocalSecret(SECRET);
    assert.deepEqual(await getSftpCredentials({ logger: capture().logger }), SECRET);
});

test("accepts the port as a numeric string", async () => {
    useLocalSecret({ ...SECRET, port: "22" });
    assert.equal((await getSftpCredentials({ logger: capture().logger })).port, 22);
});

test("fails when SFTP_SECRET_ARN is not set", async () => {
    resetConfigForTests();
    delete process.env.SFTP_SECRET_ARN;
    await assert.rejects(getSftpCredentials({ logger: capture().logger }), /SFTP_SECRET_ARN/);
});

test("fails when the secret cannot be loaded, and logs why", async () => {
    const { err, lines } = await credentialError(undefined); // the local env var is missing
    assert.ok(err instanceof SftpError);
    assert.equal(err.kind, "credentials");
    assert.equal(err.message, "Could not load the SFTP credentials");
    assert.ok(err.cause, "the cause is kept on the error");

    const [entry] = logged(lines, "SFTP credentials could not be loaded");
    assert.equal(entry.level, "error");
    assert.equal(entry.kind, "credentials");
    assert.match(entry.causeMessage, /SFTP_SECRET_JSON/); // names the missing variable, not a value
});

test("fails, without echoing the secret, when a field is missing or malformed", async () => {
    for (const secret of [
        { ...SECRET, host: undefined },
        { ...SECRET, host: "" },
        { ...SECRET, username: undefined },
        { ...SECRET, password: undefined },
        { ...SECRET, password: "   " },
        { ...SECRET, port: undefined },
        { ...SECRET, port: "abc" },
        { ...SECRET, port: 0 },
        { ...SECRET, port: 70000 },
        { ...SECRET, port: 22.5 },
        `not json at all ${PASSWORD}`,
        "[]",
    ]) {
        const { err, lines } = await credentialError(secret);
        assert.ok(err instanceof SftpError, JSON.stringify(secret));
        assert.equal(err.kind, "credentials");
        assert.doesNotMatch(err.message, /pa55|sftp\.internal|crmfeed/);
        assert.doesNotMatch(JSON.stringify(lines), /pa55|sftp\.internal|crmfeed/, "the log must not echo the secret either");
    }
});

test("the log names the invalid fields, never their values", async () => {
    const { lines } = await credentialError({ host: "", port: "abc", username: "crmfeed", password: PASSWORD });
    const [entry] = logged(lines, "SFTP credentials are invalid");
    assert.deepEqual(entry.invalidFields, ["host", "port"]);
    assert.doesNotMatch(JSON.stringify(lines), /abc|pa55|crmfeed/);

    const whole = await credentialError("[]");
    assert.deepEqual(logged(whole.lines, "SFTP credentials are invalid")[0].invalidFields, ["secret"]);
});

// ---------------------------------------------------------------------------------------------
// Connection: a stand-in for ssh2-sftp-client
// ---------------------------------------------------------------------------------------------

/**
 * `script` shapes what the fake does:
 *   connect          an Error to throw from connect()
 *   list, get, end   an Error to throw, or the value to return
 *   rawClient        the object exposed as `client.client` (default: records destroy());
 *                    null removes the property, to model a library version without it
 */
function fakeClient(script = {}) {
    const calls = { constructed: 0, connect: [], list: [], get: [], end: 0, destroy: 0 };
    class FakeClient {
        constructor() {
            calls.constructed += 1;
            if (script.rawClient !== null) {
                this.client =
                    script.rawClient ||
                    {
                        destroy() {
                            calls.destroy += 1;
                        },
                    };
            }
        }
        async connect(options) {
            calls.connect.push(options);
            if (script.connect) throw script.connect;
        }
        async list(path) {
            calls.list.push(path);
            if (script.list instanceof Error) throw script.list;
            return script.list || [];
        }
        async get(path) {
            calls.get.push(path);
            if (script.get instanceof Error) throw script.get;
            return script.get === undefined ? Buffer.from("file contents") : script.get;
        }
        async end() {
            calls.end += 1;
            if (script.end) throw script.end;
        }
    }
    return { Client: FakeClient, calls };
}

/** connectSftp with a fake client and captured logs. */
async function connect(script, credentials = SECRET, options = {}) {
    const { Client, calls } = fakeClient(script);
    const { logger, lines } = capture();
    const sftp = await connectSftp(credentials, { Client, logger, ...options });
    return { sftp, calls, lines };
}

/** The same, expecting the connection to fail. */
async function connectError(script, credentials = SECRET, options = {}) {
    const { Client, calls } = fakeClient(script);
    const { logger, lines } = capture();
    try {
        await connectSftp(credentials, { Client, logger, ...options });
    } catch (err) {
        return { err, calls, lines };
    }
    assert.fail("expected the connection to fail");
}

test("connects with the credentials and a connection timeout", async () => {
    const { calls } = await connect();
    assert.equal(calls.connect.length, 1);
    const options = calls.connect[0];
    assert.deepEqual(
        { host: options.host, port: options.port, username: options.username, password: options.password },
        SECRET,
    );
    assert.ok(options.readyTimeout > 0);
});

test("a failed connection becomes a safe SftpError that keeps the cause", async () => {
    const cause = new Error("getaddrinfo ENOTFOUND sftp.internal.example");
    const { err } = await connectError({ connect: cause });
    assert.ok(err instanceof SftpError);
    assert.equal(err.kind, "connect");
    assert.equal(err.message, "Could not connect to the SFTP server");
    assert.doesNotMatch(err.message, /sftp\.internal|pa55/);
    assert.equal(err.cause, cause);
});

// ---------------------------------------------------------------------------------------------
// Failure logging
// ---------------------------------------------------------------------------------------------

test("a connection failure is logged with its technical cause", async () => {
    const cause = Object.assign(new Error("getConnection: connect ECONNREFUSED 10.0.12.34:22"), { code: "ECONNREFUSED" });
    const { lines } = await connectError({ connect: cause });

    const [entry] = logged(lines, "SFTP connection failed");
    assert.equal(entry.level, "error");
    assert.equal(entry.kind, "connect");
    assert.equal(entry.reason, "connection_refused");
    assert.equal(entry.causeCode, "ECONNREFUSED");
    assert.equal(entry.causeName, "Error");
    assert.match(entry.causeMessage, /ECONNREFUSED 10\.0\.12\.34:22/);
    assert.equal(entry.host, SECRET.host);
    assert.equal(entry.port, 22);
});

test("connection failures are classified so logs can be filtered", async () => {
    const cases = [
        [new Error("getConnection: All configured authentication methods failed"), "authentication_failed"],
        [new Error("getConnection: Timed out while waiting for handshake"), "timeout"],
        [Object.assign(new Error("connect ETIMEDOUT 10.0.0.1:22"), { code: "ETIMEDOUT" }), "timeout"],
        [Object.assign(new Error("getaddrinfo ENOTFOUND h"), { code: "ENOTFOUND" }), "host_not_found"],
        [new Error("getConnection: getaddrinfo EAI_AGAIN h"), "host_not_found"],
        [new Error("connect ECONNREFUSED 127.0.0.1:22"), "connection_refused"],
        [new Error("sftp: Unable to start subsystem: sftp"), "sftp_subsystem_unavailable"],
        [new Error("something unexpected"), "unknown"],
    ];
    for (const [cause, expected] of cases) {
        const { lines } = await connectError({ connect: cause });
        assert.equal(logged(lines, "SFTP connection failed")[0].reason, expected, cause.message);
    }
});

test("the password is scrubbed from logged cause messages, and never logged as a field", async () => {
    const cause = new Error(`login rejected for crmfeed using ${PASSWORD} (again: ${PASSWORD})`);
    const { lines } = await connectError({ connect: cause });

    const output = JSON.stringify(lines);
    assert.doesNotMatch(output, /pa55-w0rd-MARKER/);
    assert.match(logged(lines, "SFTP connection failed")[0].causeMessage, /login rejected for crmfeed using \[REDACTED\] \(again: \[REDACTED\]\)/);
    for (const entry of lines) {
        assert.ok(!("password" in entry) && !("username" in entry), "credentials are never logged as fields");
    }
});

test("a very long cause message is truncated", async () => {
    const { lines } = await connectError({ connect: new Error("x".repeat(5000)) });
    assert.ok(logged(lines, "SFTP connection failed")[0].causeMessage.length <= 300);
});

test("a thrown value that is not an Error is still logged safely", async () => {
    const { err, lines } = await connectError({ connect: `plain string with ${PASSWORD}` });
    assert.equal(err.kind, "connect");
    assert.doesNotMatch(JSON.stringify(lines), /pa55/);
});

test("a listing failure is logged with the directory and the cause", async () => {
    const { sftp, lines } = await connect({ list: Object.assign(new Error("No such file"), { code: 2 }) });
    await assert.rejects(sftp.listFiles(), (err) => err.kind === "list" && err.message === "Could not list files on the SFTP server");

    const [entry] = logged(lines, "SFTP file listing failed");
    assert.equal(entry.level, "error");
    assert.equal(entry.directory, "/outbound");
    assert.match(entry.causeMessage, /No such file/);
    assert.equal(entry.causeCode, 2);
});

test("a download failure is logged with the file name and the cause", async () => {
    const { sftp, lines } = await connect({ get: Object.assign(new Error("Permission denied"), { code: 3 }) });
    await assert.rejects(sftp.download({ name: "transactions_20261004.csv" }), (err) => err.kind === "download");

    const [entry] = logged(lines, "SFTP file download failed");
    assert.equal(entry.fileName, "transactions_20261004.csv");
    assert.match(entry.causeMessage, /Permission denied/);
    assert.equal(entry.causeCode, 3);
});

test("a download that does not produce a Buffer logs what it got instead", async () => {
    const { sftp, lines } = await connect({ get: "/tmp/somewhere" });
    await assert.rejects(sftp.download({ name: "transactions_20261004.csv" }), (err) => err.kind === "download");
    assert.equal(logged(lines, "SFTP file download failed")[0].receivedType, "string");
});

test("nothing sensitive reaches the logs across all failure points", async () => {
    const leaky = (what) => new Error(`${what} failed with ${PASSWORD}`);
    const all = [];
    all.push(...(await connectError({ connect: leaky("connect") })).lines);
    const { sftp, lines } = await connect({ list: leaky("list"), get: leaky("get") });
    await sftp.listFiles().catch(() => {});
    await sftp.download({ name: "transactions_20261004.csv" }).catch(() => {});
    all.push(...lines);
    assert.ok(all.some((l) => l.level === "error"));
    assert.doesNotMatch(JSON.stringify(all), /pa55-w0rd-MARKER/);
});

// ---------------------------------------------------------------------------------------------
// Listing, downloading and closing
// ---------------------------------------------------------------------------------------------

test("lists the outbound folder and returns only transaction files, oldest first", async () => {
    const { sftp, calls } = await connect({
        list: [
            { name: "transactions_20261003.csv", type: "-" },
            { name: "readme.txt", type: "-" },
            { name: "transactions_20261001.csv", type: "-" },
            { name: "transactions_20261002.csv", type: "d" },
            { name: "transactions_20261002.csv.tmp", type: "-" },
        ],
    });
    const files = await sftp.listFiles();
    assert.deepEqual(calls.list, [REMOTE_DIR]);
    assert.equal(REMOTE_DIR, "/outbound");
    assert.deepEqual(files, [
        { name: "transactions_20261001.csv", fileDate: "2026-10-01" },
        { name: "transactions_20261003.csv", fileDate: "2026-10-03" },
    ]);
});

test("a failed listing becomes a safe SftpError", async () => {
    const { sftp } = await connect({ list: new Error("No such file /outbound") });
    await assert.rejects(sftp.listFiles(), (err) => {
        assert.equal(err.kind, "list");
        assert.equal(err.message, "Could not list files on the SFTP server");
        return true;
    });
});

test("downloads a file from the outbound folder as a Buffer", async () => {
    const { sftp, calls } = await connect({ get: Buffer.from("a,b\n1,2\n") });
    const content = await sftp.download({ name: "transactions_20261004.csv" });
    assert.deepEqual(calls.get, ["/outbound/transactions_20261004.csv"]);
    assert.ok(Buffer.isBuffer(content));
    assert.equal(content.toString(), "a,b\n1,2\n");
});

test("a failed download becomes a safe SftpError", async () => {
    const { sftp } = await connect({ get: new Error("connection reset by 10.0.0.5") });
    await assert.rejects(sftp.download({ name: "transactions_20261004.csv" }), (err) => {
        assert.equal(err.kind, "download");
        assert.doesNotMatch(err.message, /10\.0\.0\.5/);
        assert.ok(err.cause);
        return true;
    });
});

test("a download that does not produce a Buffer is treated as a failure", async () => {
    const { sftp } = await connect({ get: "/tmp/somewhere" });
    await assert.rejects(sftp.download({ name: "transactions_20261004.csv" }), (err) => err.kind === "download");
});

test("close ends the connection and does not touch the underlying client when it succeeds", async () => {
    const { sftp, calls } = await connect();
    await sftp.close();
    assert.equal(calls.end, 1);
    assert.equal(calls.destroy, 0);
});

test("a failed close logs only the error's name and code, never its message", async () => {
    const err = Object.assign(new Error(`end: write EPIPE to sftp.internal.example with ${PASSWORD}`), { code: "EPIPE" });
    const { sftp, calls, lines } = await connect({ end: err });
    await assert.doesNotReject(sftp.close());
    assert.equal(calls.end, 1);

    const [entry] = logged(lines, "Closing the SFTP connection failed");
    assert.equal(entry.level, "warn");
    assert.equal(entry.errorName, "Error");
    assert.equal(entry.code, "EPIPE");
    assert.ok(!("reason" in entry) && !("causeMessage" in entry));
    assert.doesNotMatch(JSON.stringify(lines), /sftp\.internal|pa55|write EPIPE/);
});

test("a failed close also drops the underlying connection", async () => {
    const { sftp, calls } = await connect({ end: new Error("boom") });
    await sftp.close();
    assert.equal(calls.destroy, 1);
});

test("a failed close does not throw even when the underlying client is unavailable", async () => {
    const { sftp, lines } = await connect({ end: new Error("boom"), rawClient: null });
    await assert.doesNotReject(sftp.close());
    assert.equal(logged(lines, "Could not release the SFTP connection: the library's internal client is not available").length, 1);
});

// ---------------------------------------------------------------------------------------------
// Cleanup of partially established connections
// ---------------------------------------------------------------------------------------------

test("a failed connect drops whatever was half-established", async () => {
    // e.g. SSH login worked but the SFTP subsystem could not start: ssh2-sftp-client's own end()
    // would do nothing here, so the underlying ssh2 client must be destroyed.
    const { calls } = await connectError({ connect: new Error("sftp: Unable to start subsystem: sftp") });
    assert.equal(calls.destroy, 1);
    assert.equal(calls.end, 0, "end() is a no-op without an SFTP session, so it is not relied on");
});

test("a failed connect still throws the SftpError when the underlying client is missing", async () => {
    const { err, lines } = await connectError({ connect: new Error("boom"), rawClient: null });
    assert.ok(err instanceof SftpError);
    assert.equal(err.kind, "connect");
    assert.equal(logged(lines, "Could not release the SFTP connection: the library's internal client is not available").length, 1);
});

test("a failed connect still throws the SftpError when the underlying client has no destroy()", async () => {
    const { err } = await connectError({ connect: new Error("boom"), rawClient: {} });
    assert.equal(err.kind, "connect");
});

test("a failed connect still throws the original SftpError when destroying the connection throws", async () => {
    const rawClient = {
        destroy() {
            throw Object.assign(new Error("already gone"), { code: "ERR_X" });
        },
    };
    const { err, lines } = await connectError({ connect: new Error("boom"), rawClient });
    assert.equal(err.kind, "connect");
    assert.equal(err.message, "Could not connect to the SFTP server");
    const [warning] = logged(lines, "Releasing the SFTP connection failed");
    assert.equal(warning.code, "ERR_X");
    assert.ok(!("causeMessage" in warning));
});

test("a connection that succeeds is not destroyed", async () => {
    const { calls } = await connect();
    assert.equal(calls.destroy, 0);
});

test("lists the unsupported files in the outbound folder, and only regular files", async () => {
    const { sftp, calls } = await connect({
        list: [
            { name: "transactions_20261001.csv", type: "-" },
            { name: "transactions_20261340.csv", type: "-" },
            { name: "notes.txt", type: "-" },
            { name: "archive", type: "d" },
            { name: "transactions_20261002.csv.tmp", type: "-" },
        ],
    });
    assert.deepEqual(await sftp.listUnsupportedFiles(), [{ name: "notes.txt" }, { name: "transactions_20261340.csv" }]);
    assert.deepEqual(calls.list, [REMOTE_DIR]);
});

test("a failed listing of unsupported files becomes the same safe SftpError", async () => {
    const { sftp } = await connect({ list: new Error("No such file /outbound") });
    await assert.rejects(sftp.listUnsupportedFiles(), (err) => {
        assert.equal(err.kind, "list");
        assert.equal(err.message, "Could not list files on the SFTP server");
        return true;
    });
});
