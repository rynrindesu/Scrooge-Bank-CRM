"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { parseMessage } = require("../src/message");
const { createHandler } = require("../src/handler");
const { createLogger } = require("@crm/shared/logging");
const { main, parseCliArgs, buildEvent, eventFromArgs, loadEnvFile, checkTargets, SCHEDULED_MESSAGE } = require("../scripts/invoke-local");

/** Settings that point only at this computer, like .env.example. */
const LOCAL_ENV = Object.freeze({
    DB_HOST: "localhost",
    DB_SECRET_ARN: "local:DB_SECRET_JSON",
    SFTP_SECRET_ARN: "local:SFTP_SECRET_JSON",
    SFTP_SECRET_JSON: '{"host":"localhost","port":22,"username":"crmfeed","password":"s3cret-pass"}',
    S3_ENDPOINT: "http://127.0.0.1:9100",
    ACCOUNT_LOOKUP_MODE: "stub",
});

// ---------------------------------------------------------------------------------------------
// The sample events match what the real handler accepts
// ---------------------------------------------------------------------------------------------

test("the events the script builds go through the real handler and reach processMessage with the parsed message", async () => {
    const events = [
        ["scheduled", eventFromArgs({})],
        ["admin", eventFromArgs({ admin: "ops-1" })],
    ];
    for (const [name, event] of events) {
        const received = [];
        const logger = createLogger({ service: "test", write: () => {} });
        const handler = createHandler({ processMessage: async (message) => received.push(message), logger });
        await handler(event, { awsRequestId: "local" });
        assert.equal(received.length, 1, name);
        assert.deepEqual(received[0], parseMessage(event.Records[0]), name);
    }
});

test("buildEvent wraps a message in one SQS record, with a fresh messageId each time", () => {
    const a = buildEvent(SCHEDULED_MESSAGE);
    const b = buildEvent(SCHEDULED_MESSAGE);
    assert.equal(a.Records.length, 1);
    assert.deepEqual(JSON.parse(a.Records[0].body), SCHEDULED_MESSAGE);
    assert.notEqual(a.Records[0].messageId, b.Records[0].messageId);
    assert.equal(parseMessage(a.Records[0]).requestId, a.Records[0].messageId);
});

test("eventFromArgs: default is the scheduled message, --admin builds a valid Admin message, --event reads a file", () => {
    assert.deepEqual(JSON.parse(eventFromArgs({}).Records[0].body), SCHEDULED_MESSAGE);

    const admin = eventFromArgs({ admin: "  user-7  " });
    const parsed = parseMessage(admin.Records[0]);
    assert.deepEqual([parsed.triggeredBy, parsed.requestedBy], ["Admin", "user-7"]);
    assert.match(parsed.requestId, /^[0-9a-f-]{36}$/);

    const custom = { Records: [{ messageId: "m", body: "{}" }] };
    assert.deepEqual(eventFromArgs({ event: "x.json" }, () => JSON.stringify(custom)), custom);
    assert.throws(() => eventFromArgs({ event: "x.json" }, () => "not json"), /Cannot read the event file x\.json/);
    assert.throws(() => eventFromArgs({ event: "x.json" }, () => { throw new Error("ENOENT"); }), /Cannot read the event file/);
});

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

test("parseCliArgs: defaults and every option", () => {
    assert.deepEqual(parseCliArgs([]), { bundle: false, dist: undefined, event: undefined, admin: undefined, envFile: undefined, allowRemote: false, help: false });
    assert.deepEqual(parseCliArgs(["--bundle", "--dist", "d", "--event", "e.json", "--env-file", "x.env", "--allow-remote", "--help"]), {
        bundle: true, dist: "d", event: "e.json", admin: undefined, envFile: "x.env", allowRemote: true, help: true,
    });
    assert.equal(parseCliArgs(["--admin", "u1"]).admin, "u1");
});

test("parseCliArgs rejects conflicting or unknown options", () => {
    assert.throws(() => parseCliArgs(["--event", "e.json", "--admin", "u1"]), /either --event or --admin/);
    assert.throws(() => parseCliArgs(["--dist", "d"]), /--dist only makes sense together with --bundle/);
    assert.throws(() => parseCliArgs(["--admin", "  "]), /--admin needs a user ID/);
    assert.throws(() => parseCliArgs(["--nope"]));
    assert.throws(() => parseCliArgs(["stray"]));
});

// ---------------------------------------------------------------------------------------------
// The safety guard
// ---------------------------------------------------------------------------------------------

test("checkTargets: settings that point only at this computer are allowed", () => {
    const { targets, remote } = checkTargets(LOCAL_ENV);
    assert.deepEqual(remote, []);
    assert.ok(targets.length >= 3);
    for (const host of ["localhost", "127.0.0.1", "::1"]) assert.deepEqual(checkTargets({ ...LOCAL_ENV, DB_HOST: host }).remote, [], host);
});

test("checkTargets flags every kind of remote target", () => {
    const flagged = (overrides) => checkTargets({ ...LOCAL_ENV, ...overrides }).remote.join(" | ");
    assert.match(flagged({ DB_HOST: "crm-aurora.cluster-abc.ap-southeast-1.rds.amazonaws.com" }), /database/);
    assert.match(flagged({ DB_HOST: "" }), /database/, "no host at all is not 'local'");
    assert.match(flagged({ DB_SECRET_ARN: "arn:aws:secretsmanager:ap-southeast-1:1:secret:crm/db/transactions" }), /database secret/);
    assert.match(flagged({ SFTP_SECRET_ARN: "arn:aws:secretsmanager:ap-southeast-1:1:secret:crm/sftp" }), /SFTP secret/);
    assert.match(flagged({ SFTP_SECRET_JSON: '{"host":"sftp.example.com","port":22}' }), /SFTP server \(sftp\.example\.com\)/);
    assert.match(flagged({ SFTP_SECRET_JSON: "not json" }), /SFTP server/);
    assert.match(flagged({ S3_ENDPOINT: "" }), /S3 \(Amazon S3/, "no endpoint means the real Amazon S3");
    assert.match(flagged({ S3_ENDPOINT: "https://s3.ap-southeast-1.amazonaws.com" }), /S3/);
    assert.match(flagged({ ACCOUNT_LOOKUP_MODE: "api", CLIENT_SERVICE_URL: "https://api.itsag3t1.com" }), /account lookup \(api\.itsag3t1\.com\)/);
});

test("api account lookup counts as local only when both client-service and the token endpoint are on this computer", () => {
    const apiEnv = { ACCOUNT_LOOKUP_MODE: "api", CLIENT_SERVICE_URL: "http://127.0.0.1:3902", COGNITO_TOKEN_URL: "http://127.0.0.1:3903/oauth2/token" };
    assert.deepEqual(checkTargets({ ...LOCAL_ENV, ...apiEnv }).remote, [], "both on this computer");
    assert.match(checkTargets({ ...LOCAL_ENV, ...apiEnv }).targets.join("\n"), /token endpoint: 127\.0\.0\.1/);
    const tokenElsewhere = { ...LOCAL_ENV, ...apiEnv, COGNITO_TOKEN_URL: "https://crm.auth.ap-southeast-1.amazoncognito.com/oauth2/token" };
    assert.match(checkTargets(tokenElsewhere).remote.join(), /token endpoint \(crm\.auth/);
    const serviceElsewhere = { ...LOCAL_ENV, ...apiEnv, CLIENT_SERVICE_URL: "https://api.itsag3t1.com" };
    assert.match(checkTargets(serviceElsewhere).remote.join(), /account lookup \(api\.itsag3t1\.com\)/);
});

test("checkTargets reports host names only, never passwords or secret contents", () => {
    const result = checkTargets({ ...LOCAL_ENV, DB_SECRET_JSON: '{"username":"u","password":"db-pass-123"}' });
    assert.doesNotMatch(JSON.stringify(result), /s3cret-pass|db-pass-123|crmfeed/);
});

// ---------------------------------------------------------------------------------------------
// loadEnvFile
// ---------------------------------------------------------------------------------------------

test("loadEnvFile: a missing default file is fine, a missing named file is an error, an existing one is loaded", () => {
    const loaded = [];
    const base = { load: (f) => loaded.push(f) };
    assert.deepEqual(loadEnvFile(".env", { ...base, explicit: false, exists: () => false }).loaded, false);
    assert.throws(() => loadEnvFile("custom.env", { ...base, explicit: true, exists: () => false }), /Settings file not found: custom\.env/);
    assert.equal(loadEnvFile(".env", { ...base, explicit: false, exists: () => true }).loaded, true);
    assert.deepEqual(loaded, [path.resolve(".env")]);
});

// ---------------------------------------------------------------------------------------------
// main()
// ---------------------------------------------------------------------------------------------

function harness(overrides = {}) {
    const out = [];
    const err = [];
    const calls = { loadEnv: [], loadEntry: [], handler: [] };
    const deps = {
        env: { ...LOCAL_ENV },
        log: (line) => out.push(line),
        errorLog: (line) => err.push(line),
        loadEnv: (file, options) => (calls.loadEnv.push([file, options]), { loaded: true, file: path.resolve(file) }),
        loadEntry: (entry) => (calls.loadEntry.push(entry), { handler: async (event, context) => calls.handler.push([event, context]) }),
        exists: () => true,
        ...overrides,
    };
    return { deps, out, err, calls };
}

test("main --help prints the usage and runs nothing", async () => {
    const h = harness();
    assert.equal(await main(["--help"], h.deps), 0);
    assert.match(h.out.join("\n"), /Usage: node scripts\/invoke-local\.js/);
    assert.equal(h.calls.loadEntry.length, 0);
});

test("main with bad arguments exits with 2 and shows the usage", async () => {
    const h = harness();
    assert.equal(await main(["--event", "a", "--admin", "b"], h.deps), 2);
    assert.match(h.err.join("\n"), /either --event or --admin[\s\S]*Usage/);
});

test("main loads the settings file BEFORE the handler, then calls the handler once with a scheduled SQS event", async () => {
    const h = harness();
    assert.equal(await main([], h.deps), 0);
    assert.deepEqual(h.calls.loadEnv[0][0], ".env");
    assert.equal(h.calls.handler.length, 1);
    const [event, context] = h.calls.handler[0];
    assert.deepEqual(JSON.parse(event.Records[0].body), SCHEDULED_MESSAGE);
    assert.match(context.awsRequestId, /^[0-9a-f-]{36}$/);
    assert.equal(context.getRemainingTimeInMillis(), 300000);
    assert.equal(h.calls.loadEntry[0], path.resolve(__dirname, "..", "index.js"), "the source code by default");
});

test("main --bundle runs <dist>/index.js, and --dist points at another copy", async () => {
    const h = harness();
    assert.equal(await main(["--bundle", "--dist", "/somewhere/dist"], h.deps), 0);
    assert.equal(h.calls.loadEntry[0], path.resolve("/somewhere/dist", "index.js"));
    const d = harness();
    await main(["--bundle"], d.deps);
    assert.equal(d.calls.loadEntry[0], path.resolve(__dirname, "..", "dist", "index.js"));
});

test("main --admin sends an Admin message", async () => {
    const h = harness();
    assert.equal(await main(["--admin", "ops-1"], h.deps), 0);
    assert.deepEqual(JSON.parse(h.calls.handler[0][0].Records[0].body).requestedBy, "ops-1");
});

test("main refuses to run when a target is not on this computer, and does not even load the handler", async () => {
    const h = harness({ env: { ...LOCAL_ENV, DB_HOST: "crm-aurora.example.rds.amazonaws.com" } });
    assert.equal(await main([], h.deps), 2);
    assert.match(h.err.join("\n"), /Refusing to run[\s\S]*database \(crm-aurora/);
    assert.equal(h.calls.loadEntry.length, 0);
    assert.equal(h.calls.handler.length, 0);
});

test("main --allow-remote runs anyway", async () => {
    const h = harness({ env: { ...LOCAL_ENV, DB_HOST: "crm-aurora.example.rds.amazonaws.com" } });
    assert.equal(await main(["--allow-remote"], h.deps), 0);
    assert.equal(h.calls.handler.length, 1);
});

test("main exits 1 when the handler throws, and does not print the error text", async () => {
    const h = harness({ loadEntry: () => ({ handler: async () => { throw Object.assign(new Error("password=hunter2 failed"), { name: "InvalidMessageError", code: "VALIDATION_FAILED" }); } }) });
    assert.equal(await main([], h.deps), 1);
    assert.match(h.err.join("\n"), /InvalidMessageError \(VALIDATION_FAILED\)/);
    assert.doesNotMatch(h.err.join("\n") + h.out.join("\n"), /hunter2/);
});

test("main stops with 2, and does not blame the handler, when a named settings file or the event file is missing", async () => {
    const h = harness({ loadEnv: (file) => { throw new Error(`Settings file not found: ${file}`); } });
    assert.equal(await main(["--env-file", "nope.env"], h.deps), 2);
    assert.match(h.err.join("\n"), /Settings file not found: nope\.env/);
    assert.doesNotMatch(h.err.join("\n"), /Handler threw/);
    assert.equal(h.calls.handler.length, 0);

    const g = harness();
    assert.equal(await main(["--event", "/no/such/event.json"], g.deps), 2);
    assert.match(g.err.join("\n"), /Cannot read the event file/);
    assert.equal(g.calls.handler.length, 0);
});

test("main --bundle without a build tells the user to build, and exits with 2", async () => {
    const h = harness({ exists: () => false });
    assert.equal(await main(["--bundle", "--dist", "/no/such/folder"], h.deps), 2);
    assert.equal(h.calls.handler.length, 0);
    assert.match(h.err.join("\n"), /does not exist\. Build it first: npm run build/);
});
