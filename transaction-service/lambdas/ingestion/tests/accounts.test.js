"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { resetConfigForTests } = require("@crm/shared/config");
const { clearServiceToken } = require("@crm/shared/http-client");
const { AppError } = require("@crm/shared/errors");
const { createLogger } = require("@crm/shared/logging");
const { createAccountLookup } = require("../src/accounts");
const { createStubLookup, parseAccountsFixture, DEFAULT_FIXTURE_PATH } = require("../src/accounts/stub");
const { createApiLookup, parseLookupResponse } = require("../src/accounts/api");
const { AccountLookupError } = require("../src/errors");

// The temporary fixture. Its extra fields (accountType, behaviourType) are placeholders: the real
// fixture's layout belongs to the mock core-banking work and is not agreed yet.
const FIXTURE = path.join(__dirname, "fixtures", "accounts.json");

const CLIENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // CLIENT_A, Active
const ACCOUNT_2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // CLIENT_A, Closed
const CLIENT_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ACCOUNT_3 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // CLIENT_B, Active
const UNKNOWN = "12345678-1234-4234-8234-123456789012";

function capture() {
    const lines = [];
    const logger = createLogger({ service: "test", write: (l) => lines.push(JSON.parse(l)) });
    return { logger, lines };
}
const account = (accountId, clientId, extra = {}) => ({ accountId, clientId, accountStatus: "Active", ...extra });

/** Run fn with some environment variables set (undefined deletes), then put them back. */
async function withEnv(vars, fn) {
    const saved = {};
    for (const name of Object.keys(vars)) saved[name] = process.env[name];
    for (const [name, value] of Object.entries(vars)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    resetConfigForTests();
    try {
        return await fn();
    } finally {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        resetConfigForTests();
    }
}

function thrown(fn) {
    try {
        fn();
    } catch (err) {
        return err;
    }
    assert.fail("expected an error");
}
async function rejection(promise) {
    try {
        await promise;
    } catch (err) {
        return err;
    }
    assert.fail("expected the promise to reject");
}

// ---------------------------------------------------------------------------------------------
// ACCOUNT_LOOKUP_MODE
// ---------------------------------------------------------------------------------------------

test("ACCOUNT_LOOKUP_MODE has no default: unset means the run cannot start", async () => {
    await withEnv({ ACCOUNT_LOOKUP_MODE: undefined, ACCOUNTS_FIXTURE_PATH: FIXTURE }, () => {
        const { logger, lines } = capture();
        const err = thrown(() => createAccountLookup({ logger })); // even with a usable fixture available
        assert.ok(err instanceof AccountLookupError);
        assert.equal(err.kind, "config");
        assert.equal(err.message, "ACCOUNT_LOOKUP_MODE must be set to stub or api");
        assert.deepEqual(err.details, [{ field: "ACCOUNT_LOOKUP_MODE", issue: "is not set" }]);
        assert.equal(lines.find((l) => l.level === "error").setting, "ACCOUNT_LOOKUP_MODE");
    });
});

test("empty, blank and unrecognised modes are errors too, and the value is not echoed", () => {
    for (const mode of ["", "   ", null, 42]) {
        const err = thrown(() => createAccountLookup({ mode, logger: capture().logger }));
        assert.equal(err.kind, "config");
        assert.deepEqual(err.details, [{ field: "ACCOUNT_LOOKUP_MODE", issue: "is not set" }]);
    }
    for (const mode of ["mock", "stubs", "API-v2", "SECRET-VALUE"]) {
        const { logger, lines } = capture();
        const err = thrown(() => createAccountLookup({ mode, logger }));
        assert.equal(err.kind, "config");
        assert.deepEqual(err.details, [{ field: "ACCOUNT_LOOKUP_MODE", issue: "is not a known mode" }]);
        assert.doesNotMatch(JSON.stringify([err.message, err.details, lines]), new RegExp(mode));
    }
});

test("stub and api are selected by ACCOUNT_LOOKUP_MODE, in any case", async () => {
    const { logger, lines } = capture();
    const stub = createAccountLookup({ mode: " Stub ", logger, stub: { fixturePath: FIXTURE } });
    assert.deepEqual(Object.keys(await stub([ACCOUNT_1])), [ACCOUNT_1]);
    assert.equal(lines.find((l) => l.message === "Account lookup ready").mode, "stub");

    let called = false;
    const api = createAccountLookup({
        mode: "API",
        logger,
        api: {
            env: { CLIENT_SERVICE_URL: "https://client.example", COGNITO_TOKEN_URL: "https://token.example", SERVICE_CLIENT_SECRET_ARN: "arn" },
            callService: async () => {
                called = true;
                return { data: { accounts: [account(ACCOUNT_3, CLIENT_B)] } };
            },
        },
    });
    assert.deepEqual(Object.keys(await api([ACCOUNT_3])), [ACCOUNT_3]);
    assert.ok(called);
    assert.equal(lines.filter((l) => l.message === "Account lookup ready").pop().mode, "api");
});

test("the mode is read from the environment when it is not passed in", async () => {
    await withEnv({ ACCOUNT_LOOKUP_MODE: "stub", ACCOUNTS_FIXTURE_PATH: FIXTURE }, async () => {
        const lookup = createAccountLookup({ logger: capture().logger });
        assert.deepEqual(await lookup([ACCOUNT_1]), { [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: "Active" } });
    });
});

// ---------------------------------------------------------------------------------------------
// parseAccountsFixture: every assumption about the fixture's layout
// ---------------------------------------------------------------------------------------------

function fixtureProblems(json) {
    const err = thrown(() => parseAccountsFixture(json));
    assert.ok(err instanceof AccountLookupError);
    assert.equal(err.kind, "config");
    assert.equal(err.message, "The accounts fixture is malformed");
    return err.details;
}

test("reads accountId, clientId and accountStatus and ignores every other field", () => {
    const accounts = parseAccountsFixture([
        account(ACCOUNT_1, CLIENT_A, { accountType: "Savings", behaviourType: "declining", anything: { nested: true }, balance: 12 }),
    ]);
    assert.deepEqual([...accounts], [[ACCOUNT_1, { clientId: CLIENT_A, accountStatus: "Active" }]]);
});

test("ids are lower-cased, a missing accountStatus becomes null and any status text is kept", () => {
    const accounts = parseAccountsFixture([
        { accountId: ACCOUNT_1.toUpperCase(), clientId: CLIENT_A.toUpperCase() },
        { accountId: ACCOUNT_2, clientId: CLIENT_A, accountStatus: null },
        account(ACCOUNT_3, CLIENT_B, { accountStatus: "Dormant" }),
    ]);
    assert.deepEqual(accounts.get(ACCOUNT_1), { clientId: CLIENT_A, accountStatus: null });
    assert.deepEqual(accounts.get(ACCOUNT_2), { clientId: CLIENT_A, accountStatus: null });
    assert.deepEqual(accounts.get(ACCOUNT_3), { clientId: CLIENT_B, accountStatus: "Dormant" });
});

test("an empty list is a valid fixture with no accounts", () => {
    assert.equal(parseAccountsFixture([]).size, 0);
});

test("a fixture that is not a list is rejected", () => {
    for (const json of [{}, { accounts: [] }, null, "text", 7, true]) {
        assert.deepEqual(fixtureProblems(json), [{ index: null, field: "(file)", issue: "must be a list of accounts" }]);
    }
});

test("an entry that is not an object is rejected, with its position", () => {
    assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A), null, 5, [], "x"]), [
        { index: 1, field: "(entry)", issue: "must be an object" },
        { index: 2, field: "(entry)", issue: "must be an object" },
        { index: 3, field: "(entry)", issue: "must be an object" },
        { index: 4, field: "(entry)", issue: "must be an object" },
    ]);
});

test("a missing or malformed accountId or clientId is rejected, with its position", () => {
    for (const bad of [undefined, null, "", "not-a-uuid", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb", 123, {}]) {
        assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A), { accountId: bad, clientId: CLIENT_A }]), [
            { index: 1, field: "accountId", issue: "must be a valid UUID" },
        ]);
        assert.deepEqual(fixtureProblems([{ accountId: ACCOUNT_1, clientId: bad }]), [
            { index: 0, field: "clientId", issue: "must be a valid UUID" },
        ]);
    }
});

test("a non-text accountStatus is rejected", () => {
    for (const accountStatus of [5, true, {}, ["Active"]]) {
        assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A, { accountStatus })]), [
            { index: 0, field: "accountStatus", issue: "must be text" },
        ]);
    }
});

test("a repeated accountId is rejected, whether it repeats the same client or a different one, in any case", () => {
    const problem = [{ index: 1, field: "accountId", issue: "appears more than once" }];
    assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A), account(ACCOUNT_1, CLIENT_A)]), problem, "same client");
    assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A), account(ACCOUNT_1, CLIENT_B)]), problem, "different client");
    assert.deepEqual(fixtureProblems([account(ACCOUNT_1, CLIENT_A), account(ACCOUNT_1.toUpperCase(), CLIENT_A)]), problem, "different case");
});

test("all problems are reported together, capped, and never include the values", () => {
    const details = fixtureProblems([
        { accountId: "SECRET-ACCOUNT", clientId: "SECRET-CLIENT", accountStatus: 99 },
        account(ACCOUNT_1, CLIENT_A),
        account(ACCOUNT_1, CLIENT_A),
    ]);
    assert.deepEqual(details.map((d) => `${d.index}:${d.field}`), ["0:accountId", "0:clientId", "0:accountStatus", "2:accountId"]);
    assert.doesNotMatch(JSON.stringify(details), /SECRET|99/);

    const many = Array.from({ length: 100 }, () => ({ accountId: "bad", clientId: "bad" }));
    assert.equal(fixtureProblems(many).length, 20, "at most 20 problems are listed");
});

// ---------------------------------------------------------------------------------------------
// Stub lookup
// ---------------------------------------------------------------------------------------------

test("the stub answers in the documented format, for the accounts asked about, and leaves unknown ones out", async () => {
    const lookup = createStubLookup({ fixturePath: FIXTURE, logger: capture().logger });
    assert.deepEqual(await lookup([ACCOUNT_1, ACCOUNT_3, UNKNOWN]), {
        [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: "Active" },
        [ACCOUNT_3]: { clientId: CLIENT_B, accountStatus: "Active" },
    });
});

test("the stub ignores the fixture's extra fields and passes accountStatus through unjudged", async () => {
    const lookup = createStubLookup({ fixturePath: FIXTURE, logger: capture().logger });
    const result = await lookup([ACCOUNT_2, "ffffffff-ffff-4fff-8fff-ffffffffffff"]);
    assert.deepEqual(result[ACCOUNT_2], { clientId: CLIENT_A, accountStatus: "Closed" });
    assert.equal(result["ffffffff-ffff-4fff-8fff-ffffffffffff"].accountStatus, "Frozen");
    for (const entry of Object.values(result)) assert.deepEqual(Object.keys(entry), ["clientId", "accountStatus"]);
});

test("the stub accepts ids in any case and answers with lower-case keys; no ids, no answer", async () => {
    const lookup = createStubLookup({ fixturePath: FIXTURE, logger: capture().logger });
    assert.deepEqual(Object.keys(await lookup([ACCOUNT_1.toUpperCase()])), [ACCOUNT_1]);
    assert.deepEqual(await lookup([]), {});
});

test("the stub hands out copies, so one caller cannot change what the next one sees", async () => {
    const lookup = createStubLookup({ fixturePath: FIXTURE, logger: capture().logger });
    (await lookup([ACCOUNT_1]))[ACCOUNT_1].clientId = "changed";
    assert.equal((await lookup([ACCOUNT_1]))[ACCOUNT_1].clientId, CLIENT_A);
});

test("the stub reads the fixture once, when it is created", async () => {
    let reads = 0;
    const lookup = createStubLookup({
        fixturePath: "/somewhere/accounts.json",
        readFile: () => {
            reads += 1;
            return JSON.stringify([account(ACCOUNT_1, CLIENT_A)]);
        },
        logger: capture().logger,
    });
    assert.equal(reads, 1, "read at creation, so a bad file fails the run before any SFTP work");
    await lookup([ACCOUNT_1]);
    await lookup([ACCOUNT_3]);
    assert.equal(reads, 1);
});

test("the fixture path is configurable: by option, by ACCOUNTS_FIXTURE_PATH, and relative paths resolve from the working directory", async () => {
    const wanted = { [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: "Active" } };
    assert.deepEqual(await createStubLookup({ fixturePath: FIXTURE, logger: capture().logger })([ACCOUNT_1]), wanted);

    await withEnv({ ACCOUNTS_FIXTURE_PATH: FIXTURE }, async () => {
        assert.deepEqual(await createStubLookup({ logger: capture().logger })([ACCOUNT_1]), wanted);
    });

    const relative = path.relative(process.cwd(), FIXTURE);
    assert.ok(!path.isAbsolute(relative));
    await withEnv({ ACCOUNTS_FIXTURE_PATH: relative }, async () => {
        assert.deepEqual(await createStubLookup({ logger: capture().logger })([ACCOUNT_1]), wanted);
    });
});

test("without ACCOUNTS_FIXTURE_PATH the stub looks for the shared mock core-banking fixture, without creating it", async () => {
    assert.equal(DEFAULT_FIXTURE_PATH, path.resolve(__dirname, "../../../..", "mock-core-banking", "fixtures", "accounts.json"));
    assert.ok(DEFAULT_FIXTURE_PATH.endsWith(path.join("mock-core-banking", "fixtures", "accounts.json")));

    await withEnv({ ACCOUNTS_FIXTURE_PATH: undefined }, () => {
        const asked = [];
        const err = thrown(() =>
            createStubLookup({
                readFile: (file) => {
                    asked.push(file);
                    throw Object.assign(new Error("no such file"), { code: "ENOENT" });
                },
                logger: capture().logger,
            }),
        );
        assert.deepEqual(asked, [DEFAULT_FIXTURE_PATH]);
        assert.equal(err.kind, "config");
    });
});

test("a fixture file that cannot be read is a configuration error that names the path and keeps the cause", () => {
    const { logger, lines } = capture();
    const cause = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
    const err = thrown(() =>
        createStubLookup({ fixturePath: "/nowhere/accounts.json", readFile: () => { throw cause; }, logger }),
    );
    assert.ok(err instanceof AccountLookupError);
    assert.equal(err.kind, "config");
    assert.equal(err.message, "The accounts fixture could not be read");
    assert.equal(err.cause, cause);
    const entry = lines.find((l) => l.message === "Accounts fixture could not be read");
    assert.equal(entry.fixturePath, path.resolve("/nowhere/accounts.json")); // resolved for this OS: C:\nowhere\... on Windows
    assert.equal(entry.causeCode, "ENOENT");
});

test("a fixture that is not valid JSON is a configuration error and its text is not logged", () => {
    const { logger, lines } = capture();
    const err = thrown(() =>
        createStubLookup({ fixturePath: "/x.json", readFile: () => "[{ SECRET-TEXT, not json", logger }),
    );
    assert.equal(err.kind, "config");
    assert.equal(err.message, "The accounts fixture is not valid JSON");
    assert.doesNotMatch(JSON.stringify(lines), /SECRET-TEXT/);
});

test("a malformed fixture fails when the stub is created, with the problems logged by position only", () => {
    const { logger, lines } = capture();
    const err = thrown(() =>
        createStubLookup({
            fixturePath: "/x.json",
            readFile: () => JSON.stringify([account(ACCOUNT_1, CLIENT_A), { accountId: "SECRET-ID", clientId: CLIENT_A }]),
            logger,
        }),
    );
    assert.equal(err.message, "The accounts fixture is malformed");
    assert.deepEqual(err.details, [{ index: 1, field: "accountId", issue: "must be a valid UUID" }]);
    assert.deepEqual(lines.find((l) => l.message === "Accounts fixture is malformed").problems, err.details);
    assert.doesNotMatch(JSON.stringify(lines), /SECRET-ID/);
});

// ---------------------------------------------------------------------------------------------
// API lookup, against the documented client-service contract (see src/accounts/api.js).
// ---------------------------------------------------------------------------------------------

const API_ENV = {
    CLIENT_SERVICE_URL: "https://api.example.test",
    COGNITO_TOKEN_URL: "https://auth.example.test/oauth2/token",
    SERVICE_CLIENT_SECRET_ARN: "local:SERVICE_CLIENT_SECRET_JSON",
};

/** An API lookup whose callService is a fake that records its calls and answers with `reply`. */
function apiLookup(reply, { env = API_ENV } = {}) {
    const calls = [];
    const { logger, lines } = capture();
    const lookup = createApiLookup({
        env,
        logger,
        callService: async (url, options) => {
            calls.push({ url, options });
            if (reply instanceof Error) throw reply;
            return reply;
        },
    });
    return { lookup, calls, lines };
}
const ok = (data) => ({ status: 200, data, headers: new Headers() });

test("api: one POST to /api/accounts/lookup with the distinct, lower-case ids, and nothing else in the request", async () => {
    const { lookup, calls } = apiLookup(ok({ accounts: [] }));
    await lookup([ACCOUNT_1, ACCOUNT_1.toUpperCase(), ACCOUNT_3, ACCOUNT_1]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.example.test/api/accounts/lookup");
    assert.deepEqual(calls[0].options, { method: "POST", body: { accountIds: [ACCOUNT_1, ACCOUNT_3] } });
    assert.ok(!("idempotencyKey" in calls[0].options), "a read-only lookup carries no idempotency key");
});

test("api: trailing slashes on CLIENT_SERVICE_URL do not double up", async () => {
    const { lookup, calls } = apiLookup(ok({ accounts: [] }), { env: { ...API_ENV, CLIENT_SERVICE_URL: "https://api.example.test//" } });
    await lookup([ACCOUNT_1]);
    assert.equal(calls[0].url, "https://api.example.test/api/accounts/lookup");
});

test("api: answers in the documented format, only for the accounts asked about", async () => {
    const { lookup } = apiLookup(
        ok({
            accounts: [
                account(ACCOUNT_1, CLIENT_A, { accountType: "Savings", extra: 1 }),
                account(ACCOUNT_3.toUpperCase(), CLIENT_B.toUpperCase(), { accountStatus: "Dormant" }),
                account("99999999-9999-4999-8999-999999999999", CLIENT_A), // not asked about: ignored
            ],
        }),
    );
    assert.deepEqual(await lookup([ACCOUNT_1, ACCOUNT_3, UNKNOWN]), {
        [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: "Active" },
        [ACCOUNT_3]: { clientId: CLIENT_B, accountStatus: "Dormant" },
    });
});

test("api: a missing accountStatus becomes null", async () => {
    const { lookup } = apiLookup(ok({ accounts: [{ accountId: ACCOUNT_1, clientId: CLIENT_A }] }));
    assert.deepEqual(await lookup([ACCOUNT_1]), { [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: null } });
});

/** `count` different UUIDs, each with a known owner. The reply helper answers a call from the ids in its body. */
const manyIds = (count) => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const answerFromBody = (calls) => ({ accountIds }) => ok({ accounts: accountIds.map((id) => account(id, CLIENT_A)) });

/** An API lookup whose fake service answers each call by `answer(body, callNumber)`. */
function groupedLookup(answer) {
    const calls = [];
    const { logger, lines } = capture();
    const lookup = createApiLookup({
        env: API_ENV,
        logger,
        callService: async (url, options) => {
            calls.push({ url, options });
            const reply = answer(options.body, calls.length);
            if (reply instanceof Error) throw reply;
            return reply;
        },
    });
    return { lookup, calls, lines };
}

test("api: exactly 100 different accounts are sent in one call", async () => {
    const ids = manyIds(100);
    const { lookup, calls } = groupedLookup(answerFromBody());
    const found = await lookup(ids);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.body.accountIds.length, 100);
    assert.equal(Object.keys(found).length, 100);
});

test("api: 101 different accounts are sent in two calls of 100 and 1, and the answers are merged", async () => {
    const ids = manyIds(101);
    const { lookup, calls } = groupedLookup(answerFromBody());
    const found = await lookup(ids);
    assert.deepEqual(calls.map((c) => c.options.body.accountIds.length), [100, 1]);
    assert.deepEqual(calls[0].options.body.accountIds, ids.slice(0, 100));
    assert.deepEqual(calls[1].options.body.accountIds, ids.slice(100));
    assert.deepEqual(Object.keys(found).sort(), [...ids].sort(), "every account from both answers is in the result");
    assert.deepEqual(found[ids[100]], { clientId: CLIENT_A, accountStatus: "Active" });
});

test("api: repeats are removed before grouping, so 150 rows of 100 accounts make one call", async () => {
    const ids = manyIds(100);
    const { lookup, calls } = groupedLookup(answerFromBody());
    await lookup([...ids, ...ids.slice(0, 50)]);
    assert.equal(calls.length, 1);
});

test("api: 250 accounts make three calls, and accounts the service does not know are left out of the merged result", async () => {
    const ids = manyIds(250);
    const unknown = new Set([ids[5], ids[150], ids[249]]);
    const { lookup, calls } = groupedLookup(({ accountIds }) => ok({ accounts: accountIds.filter((id) => !unknown.has(id)).map((id) => account(id, CLIENT_B)) }));
    const found = await lookup(ids);
    assert.deepEqual(calls.map((c) => c.options.body.accountIds.length), [100, 100, 50]);
    assert.equal(Object.keys(found).length, 247);
    assert.ok(![...unknown].some((id) => id in found));
});

test("api: a failure in the second call fails the whole lookup, and nothing is returned", async () => {
    const cause = new AppError("DEPENDENCY_UNAVAILABLE");
    const { lookup, calls, lines } = groupedLookup((body, number) => (number === 2 ? cause : answerFromBody()(body)));
    const err = await rejection(lookup(manyIds(150)));
    assert.ok(err instanceof AccountLookupError);
    assert.equal(err.kind, "unavailable");
    assert.equal(calls.length, 2);
    assert.equal(lines.find((l) => l.level === "error").accountIdCount, 50, "the log says how many accounts, never which");
});

test("api: a bad answer to the second call fails the whole lookup", async () => {
    const { lookup } = groupedLookup((body, number) => (number === 2 ? ok({}) : answerFromBody()(body)));
    const err = await rejection(lookup(manyIds(101)));
    assert.equal(err.kind, "invalid_response");
});

test("api: an account returned in two different answers is an error, not silently merged", async () => {
    const ids = manyIds(101);
    // The second answer repeats an account from the first group, with a different owner.
    const { lookup, lines } = groupedLookup(({ accountIds }, number) =>
        ok({ accounts: number === 1 ? accountIds.map((id) => account(id, CLIENT_A)) : [account(ids[0], CLIENT_B), ...accountIds.map((id) => account(id, CLIENT_A))] }),
    );
    const err = await rejection(lookup(ids));
    assert.equal(err.kind, "invalid_response");
    assert.deepEqual(err.details, [{ index: null, field: "accountId", issue: "appears in more than one response" }]);
    assert.doesNotMatch(JSON.stringify(lines), new RegExp(ids[0]), "no account ID in the log");
});

test("api: an empty accounts list is a valid answer: every account is simply unknown", async () => {
    const { lookup } = apiLookup(ok({ accounts: [] }));
    assert.deepEqual(await lookup([ACCOUNT_1]), {});
});

test("api: asking about no accounts makes no request", async () => {
    const { lookup, calls } = apiLookup(ok({ accounts: [] }));
    assert.deepEqual(await lookup([]), {});
    assert.equal(calls.length, 0);
});

test("api: a response that is not in the expected format is an error, never 'no accounts found'", async () => {
    const badBodies = [
        undefined,
        null,
        "text",
        42,
        [],
        {},
        { accounts: null },
        { accounts: {} },
        { accounts: "none" },
        { items: [account(ACCOUNT_1, CLIENT_A)] }, // a different layout
        { [ACCOUNT_1]: { clientId: CLIENT_A } }, // the lookup's own layout, keyed by account
        { accounts: [null] },
        { accounts: ["x"] },
        { accounts: [{ clientId: CLIENT_A }] },
        { accounts: [{ accountId: "not-a-uuid", clientId: CLIENT_A }] },
        { accounts: [{ accountId: ACCOUNT_1 }] },
        { accounts: [{ accountId: ACCOUNT_1, clientId: "nope" }] },
        { accounts: [account(ACCOUNT_1, CLIENT_A, { accountStatus: 5 })] },
        { accounts: [account(ACCOUNT_1, CLIENT_A), account(ACCOUNT_1, CLIENT_A)] }, // repeated
    ];
    for (const body of badBodies) {
        const { lookup, lines } = apiLookup(ok(body));
        const err = await rejection(lookup([ACCOUNT_1]));
        assert.ok(err instanceof AccountLookupError, JSON.stringify(body));
        assert.equal(err.kind, "invalid_response", JSON.stringify(body));
        assert.equal(err.message, "The account lookup response was not in the expected format");
        assert.ok(Array.isArray(err.details) && err.details.length > 0);
        assert.equal(lines.find((l) => l.level === "error").kind, "invalid_response");
    }
});

test("api: the problems with a bad response are reported by position and field only, never by value", async () => {
    const { lookup, lines } = apiLookup(ok({ accounts: [account(ACCOUNT_1, CLIENT_A), { accountId: "SECRET-ID", clientId: "SECRET-CLIENT" }] }));
    const err = await rejection(lookup([ACCOUNT_1]));
    assert.deepEqual(err.details, [
        { index: 1, field: "accountId", issue: "must be a valid UUID" },
        { index: 1, field: "clientId", issue: "must be a valid UUID" },
    ]);
    assert.doesNotMatch(JSON.stringify([err.details, lines]), /SECRET/);
});

test("api: parseLookupResponse alone is the one place that knows the response layout", () => {
    const accounts = parseLookupResponse({ accounts: [account(ACCOUNT_1, CLIENT_A, { accountType: "Savings" })] });
    assert.deepEqual([...accounts], [[ACCOUNT_1, { clientId: CLIENT_A, accountStatus: "Active" }]]);
    assert.throws(() => parseLookupResponse({}), (err) => err.kind === "invalid_response");
});

test("api: a failed request is an 'unavailable' error that keeps the cause and is logged with its code", async () => {
    const cause = new AppError("DEPENDENCY_UNAVAILABLE");
    const { lookup, lines } = apiLookup(cause);
    const err = await rejection(lookup([ACCOUNT_1]));
    assert.ok(err instanceof AccountLookupError);
    assert.equal(err.kind, "unavailable");
    assert.equal(err.message, "The account lookup request failed");
    assert.equal(err.cause, cause);
    assert.doesNotMatch(err.message, /example\.test/);

    const entry = lines.find((l) => l.message === "Account lookup request failed");
    assert.equal(entry.kind, "unavailable");
    assert.equal(entry.causeCode, "DEPENDENCY_UNAVAILABLE");
});

// ---- What may reach our logs when the request fails --------------------------------------------
// callService passes client-service's own error message and details on in the AppError it throws, so
// that text is out of our control. Only the error's name and code are logged, and how many accounts were asked about.

const SECRETS = ["SECRET-UPSTREAM-MESSAGE", "LEAKY-DETAIL-VALUE", "SECRET-SOCKET-TEXT"];
const ALL_IDS = [ACCOUNT_1, ACCOUNT_3, UNKNOWN];
const noneOf = (lines, values) => {
    const output = JSON.stringify(lines).toLowerCase();
    for (const value of values) assert.ok(!output.includes(value.toLowerCase()), `${value} must not be logged`);
};

test("api logs: an upstream error's message and details never reach our logs, only its name and code", async () => {
    const cause = new AppError(
        "VALIDATION_FAILED",
        `accountIds[0] ${UNKNOWN} is not valid: SECRET-UPSTREAM-MESSAGE`,
        [{ field: "accountIds[0]", issue: "LEAKY-DETAIL-VALUE" }],
    );
    const { lookup, lines } = apiLookup(cause);
    const err = await rejection(lookup([ACCOUNT_1, ACCOUNT_3]));

    // The full error is still there for code that catches it ...
    assert.equal(err.cause, cause);
    assert.match(err.cause.message, /SECRET-UPSTREAM-MESSAGE/);
    // ... but none of it, and no account id, was logged.
    noneOf(lines, [...SECRETS, ...ALL_IDS]);

    const entry = lines.find((l) => l.message === "Account lookup request failed");
    assert.deepEqual(Object.keys(entry).sort(), [
        "accountIdCount", "causeCode", "causeName", "kind", "level", "message", "mode", "service", "timestamp",
    ]);
    assert.equal(entry.causeName, "AppError");
    assert.equal(entry.causeCode, "VALIDATION_FAILED");
    assert.ok(!("causeMessage" in entry));
});

test("api logs: only how many accounts were asked about is logged, counting each distinct account once", async () => {
    const { lookup, lines } = apiLookup(new AppError("DEPENDENCY_UNAVAILABLE"));
    await rejection(lookup([ACCOUNT_1, ACCOUNT_1.toUpperCase(), ACCOUNT_3]));
    const entry = lines.find((l) => l.message === "Account lookup request failed");
    assert.equal(entry.accountIdCount, 2);
    noneOf(lines, ALL_IDS);
});

test("api logs: an unexpected error's message is not logged either, only its name", async () => {
    const cause = new TypeError(`fetch failed for ${ACCOUNT_1}: SECRET-SOCKET-TEXT`);
    const { lookup, lines } = apiLookup(cause);
    const err = await rejection(lookup([ACCOUNT_1]));
    assert.equal(err.cause, cause);

    const entry = lines.find((l) => l.message === "Account lookup request failed");
    assert.equal(entry.causeName, "TypeError");
    assert.ok(!("causeCode" in entry) && !("causeMessage" in entry));
    noneOf(lines, [...SECRETS, ACCOUNT_1]);
});

test("api logs: through the real callService, a client-service error body stays out of our logs", async () => {
    const env = {
        ...API_ENV,
        SERVICE_CLIENT_SECRET_JSON: JSON.stringify({ clientId: "svc-client", clientSecret: "svc-secret" }),
    };
    const upstreamBody = {
        error: {
            code: "VALIDATION_FAILED",
            message: `SECRET-UPSTREAM-MESSAGE about ${ACCOUNT_1}`,
            details: [{ field: "accountIds[0]", issue: `LEAKY-DETAIL-VALUE ${UNKNOWN}` }],
        },
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) =>
        String(url) === API_ENV.COGNITO_TOKEN_URL
            ? new Response(JSON.stringify({ access_token: "token-123", expires_in: 3600 }), { status: 200 })
            : new Response(JSON.stringify(upstreamBody), { status: 400 });
    try {
        await withEnv(env, async () => {
            clearServiceToken();
            const { logger, lines } = capture();
            const lookup = createApiLookup({ logger }); // the real callService, the real environment
            const err = await rejection(lookup([ACCOUNT_1, UNKNOWN]));

            // client-service's text really did arrive in the error callService threw ...
            assert.equal(err.kind, "unavailable");
            assert.equal(err.cause.code, "VALIDATION_FAILED");
            assert.match(err.cause.message, /SECRET-UPSTREAM-MESSAGE/);
            assert.match(JSON.stringify(err.cause.details), /LEAKY-DETAIL-VALUE/);

            // ... and none of it is in what we logged.
            noneOf(lines, [...SECRETS, ACCOUNT_1, UNKNOWN]);
            const entry = lines.find((l) => l.message === "Account lookup request failed");
            assert.deepEqual([entry.causeName, entry.causeCode, entry.accountIdCount], ["AppError", "VALIDATION_FAILED", 2]);
        });
    } finally {
        globalThis.fetch = realFetch;
        clearServiceToken();
    }
});

test("api: every kind of request failure, including an unexpected one, becomes 'unavailable'", async () => {
    for (const cause of [new AppError("INTERNAL_ERROR"), new AppError("VALIDATION_FAILED"), new TypeError("boom"), new Error("socket hang up")]) {
        const err = await rejection(apiLookup(cause).lookup([ACCOUNT_1]));
        assert.equal(err.kind, "unavailable", cause.message);
        assert.equal(err.cause, cause);
    }
});

test("api: missing settings are a configuration error at creation, naming the settings", () => {
    for (const name of Object.keys(API_ENV)) {
        const { logger, lines } = capture();
        const err = thrown(() => createApiLookup({ env: { ...API_ENV, [name]: "  " }, logger, callService: async () => {} }));
        assert.equal(err.kind, "config", name);
        assert.deepEqual(err.details, [{ field: name, issue: "is not set" }]);
        assert.deepEqual(lines.find((l) => l.level === "error").missingSettings, [name]);
    }
    const everything = thrown(() => createApiLookup({ env: {}, logger: capture().logger, callService: async () => {} }));
    assert.deepEqual(everything.details.map((d) => d.field), Object.keys(API_ENV));
});

test("api: an invalid CLIENT_SERVICE_URL is a configuration error at creation", () => {
    const err = thrown(() => createApiLookup({ env: { ...API_ENV, CLIENT_SERVICE_URL: "not a url" }, logger: capture().logger, callService: async () => {} }));
    assert.equal(err.kind, "config");
    assert.deepEqual(err.details, [{ field: "CLIENT_SERVICE_URL", issue: "must be a URL" }]);
});

// The shared callService itself, with the network replaced by a fake fetch.
test("api: goes through @crm/shared's callService: a service token, then one POST, with no retry", async () => {
    const env = {
        ...API_ENV,
        SERVICE_CLIENT_SECRET_JSON: JSON.stringify({ clientId: "svc-client", clientSecret: "svc-secret" }),
        COGNITO_SERVICE_SCOPE: "crm/internal",
    };
    const realFetch = globalThis.fetch;
    const seen = [];
    let lookupStatus = 200;
    globalThis.fetch = async (url, init) => {
        seen.push({ url: String(url), method: init.method, headers: init.headers, body: init.body && String(init.body) });
        if (String(url) === API_ENV.COGNITO_TOKEN_URL) {
            return new Response(JSON.stringify({ access_token: "token-123", expires_in: 3600 }), { status: 200 });
        }
        return new Response(JSON.stringify({ accounts: [account(ACCOUNT_1, CLIENT_A)] }), { status: lookupStatus });
    };
    try {
        await withEnv(env, async () => {
            clearServiceToken();
            const lookup = createApiLookup({ logger: capture().logger }); // the real callService, the real environment

            assert.deepEqual(await lookup([ACCOUNT_1]), { [ACCOUNT_1]: { clientId: CLIENT_A, accountStatus: "Active" } });
            assert.deepEqual(seen.map((s) => s.url), [API_ENV.COGNITO_TOKEN_URL, "https://api.example.test/api/accounts/lookup"]);
            const request = seen[1];
            assert.equal(request.method, "POST");
            assert.equal(request.headers.Authorization, "Bearer token-123");
            assert.deepEqual(JSON.parse(request.body), { accountIds: [ACCOUNT_1] });
            assert.ok(!("Idempotency-Key" in request.headers), "no idempotency key");

            // A 503 is not retried for a POST without an idempotency key: one attempt, then 'unavailable'.
            seen.length = 0;
            lookupStatus = 503;
            const err = await rejection(lookup([ACCOUNT_1]));
            assert.equal(err.kind, "unavailable");
            assert.equal(seen.filter((s) => s.url.endsWith("/api/accounts/lookup")).length, 1);
        });
    } finally {
        globalThis.fetch = realFetch;
        clearServiceToken();
    }
});
