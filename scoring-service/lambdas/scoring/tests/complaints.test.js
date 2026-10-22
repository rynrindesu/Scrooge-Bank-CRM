"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createComplaintSource } = require("../src/complaints");
const { parseComplaintFixture, DEFAULT_FIXTURE_PATH } = require("../src/complaints/stub");
const { parseCountsResponse, BATCH_SIZE } = require("../src/complaints/api");
const { ComplaintSourceError } = require("../src/errors");

const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const C3 = "33333333-3333-4333-8333-333333333333";
const API_ENV = {
    INTERACTION_SERVICE_URL: "https://api.example.test/interaction/",
    COGNITO_TOKEN_URL: "https://auth.example.test/oauth2/token",
    SERVICE_CLIENT_SECRET_ARN: "arn:aws:secretsmanager:ap-southeast-1:000000000000:secret:test",
};

const isKind = (kind) => (err) => err instanceof ComplaintSourceError && err.kind === kind;

function stubWith(json) {
    return createComplaintSource({
        mode: "stub",
        logger: silent,
        stub: { fixturePath: "/fake/complaints.json", readFile: () => JSON.stringify(json), logger: silent },
    });
}

/** An api source whose callService records each call and answers with reply(body). */
function apiWith(reply) {
    const calls = [];
    const get = createComplaintSource({
        mode: "api",
        logger: silent,
        api: {
            env: API_ENV,
            logger: silent,
            callService: async (url, options) => {
                calls.push({ url, options });
                return { status: 200, data: reply(options.body) };
            },
        },
    });
    return { get, calls };
}

/* ---------- choosing a source ---------- */

test("COMPLAINT_SOURCE must be stub or api", () => {
    assert.throws(() => createComplaintSource({ mode: undefined, logger: silent }), isKind("config"));
    assert.throws(() => createComplaintSource({ mode: "database", logger: silent }), isKind("config"));
});

test("COMPLAINT_SOURCE is trimmed and case-insensitive", async () => {
    const get = createComplaintSource({
        mode: "  STUB ",
        logger: silent,
        stub: { readFile: () => JSON.stringify([{ clientId: C1, complaintCount: 2 }]), logger: silent },
    });
    assert.deepEqual(await get([C1]), { [C1]: 2 });
});

/* ---------- stub ---------- */

test("stub: returns every requested client, 0 when the fixture has none, IDs in lowercase", async () => {
    const get = stubWith([{ clientId: C1.toUpperCase(), complaintCount: 3 }]);
    assert.deepEqual(await get([C1, C2, C1.toUpperCase()]), { [C1]: 3, [C2]: 0 });
    assert.deepEqual(await get([]), {});
});

test("stub: a malformed fixture is rejected as a whole", () => {
    const bad = [
        { notAList: true },
        [{ clientId: "not-a-uuid", complaintCount: 1 }],
        [{ clientId: C1, complaintCount: -1 }],
        [{ clientId: C1, complaintCount: 1.5 }],
        [{ clientId: C1, complaintCount: 1 }, { clientId: C1.toUpperCase(), complaintCount: 2 }],
        [null],
    ];
    for (const json of bad) assert.throws(() => parseComplaintFixture(json), isKind("config"), JSON.stringify(json));
});

test("stub: an unreadable or non-JSON fixture fails at start-up", () => {
    const opts = (readFile) => ({ mode: "stub", logger: silent, stub: { readFile, logger: silent } });
    assert.throws(() => createComplaintSource(opts(() => { throw Object.assign(new Error("nope"), { code: "ENOENT" }); })), isKind("config"));
    assert.throws(() => createComplaintSource(opts(() => "{not json")), isKind("config"));
});

test("stub: the default fixture covers the mock bank's 20 clients", async () => {
    const accounts = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../../mock-core-banking/fixtures/accounts.json"), "utf8"));
    const clientIds = [...new Set(accounts.map((a) => a.clientId.toLowerCase()))];
    const fixture = parseComplaintFixture(JSON.parse(fs.readFileSync(DEFAULT_FIXTURE_PATH, "utf8")));
    assert.equal(clientIds.length, 20);
    assert.deepEqual([...fixture.keys()].sort(), clientIds.sort());
});

test("bad arguments are rejected, not treated as no complaints", async () => {
    const get = stubWith([]);
    await assert.rejects(() => get("not a list"), isKind("invalid_request"));
    await assert.rejects(() => get([C1, 42]), isKind("invalid_request"));
    await assert.rejects(() => get(null), isKind("invalid_request"));
});

/* ---------- api ---------- */

test("api: missing or invalid settings fail at start-up", () => {
    for (const name of Object.keys(API_ENV)) {
        const env = { ...API_ENV, [name]: " " };
        assert.throws(() => createComplaintSource({ mode: "api", logger: silent, api: { env, logger: silent } }), isKind("config"), name);
    }
    const env = { ...API_ENV, INTERACTION_SERVICE_URL: "not a url" };
    assert.throws(() => createComplaintSource({ mode: "api", logger: silent, api: { env, logger: silent } }), isKind("config"));
});

test("api: one POST with the client IDs and the start of the features' 90-day Singapore window", async () => {
    const { get, calls } = apiWith(() => ({ items: [{ clientId: C1, complaintCount: 2 }] }));
    const counts = await get([C1, C2, C2], { asOfDate: "2026-10-15" });
    assert.deepEqual(counts, { [C1]: 2, [C2]: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.example.test/interaction/api/interactions/complaint-counts");
    assert.equal(calls[0].options.method, "POST");
    assert.deepEqual(calls[0].options.body, {
        since: "2026-07-16T16:00:00.000Z",
        clientIds: [C1, C2],
    });
});

test("api: no clients, no request", async () => {
    const { get, calls } = apiWith(() => ({ items: [] }));
    assert.deepEqual(await get([], { asOfDate: "2026-10-15" }), {});
    assert.equal(calls.length, 0);
});

test("api: lists are sent in batches of at most 100, the endpoint's limit", async () => {
    assert.equal(BATCH_SIZE, 100);
    const ids = Array.from({ length: BATCH_SIZE + 3 }, (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`);
    const { get, calls } = apiWith((body) => ({ items: body.clientIds.map((clientId) => ({ clientId, complaintCount: 1 })) }));
    const counts = await get(ids, { asOfDate: "2026-10-15" });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((c) => c.options.body.clientIds.length), [BATCH_SIZE, 3]);
    assert.equal(Object.keys(counts).length, ids.length);
    assert.ok(Object.values(counts).every((n) => n === 1));
});

test("api: counts for clients that weren't asked about are ignored", async () => {
    const { get } = apiWith(() => ({ items: [{ clientId: C3, complaintCount: 9 }] }));
    assert.deepEqual(await get([C1], { asOfDate: "2026-10-15" }), { [C1]: 0 });
});

test("api: asOfDate is required", async () => {
    const { get } = apiWith(() => ({ items: [] }));
    await assert.rejects(() => get([C1]), isKind("invalid_request"));
    await assert.rejects(() => get([C1], { asOfDate: "15/10/2026" }), isKind("invalid_request"));
});

test("api: an unreachable service is 'unavailable'", async () => {
    const get = createComplaintSource({
        mode: "api",
        logger: silent,
        api: { env: API_ENV, logger: silent, callService: async () => { throw Object.assign(new Error("down"), { code: "DEPENDENCY_UNAVAILABLE" }); } },
    });
    await assert.rejects(() => get([C1], { asOfDate: "2026-10-15" }), isKind("unavailable"));
});

test("api: a malformed response is rejected", async () => {
    for (const body of [null, {}, { items: "x" }, { counts: [] }, { items: [{ clientId: C1, complaintCount: -2 }] }, { items: [{ clientId: "x", complaintCount: 1 }] }]) {
        assert.throws(() => parseCountsResponse(body), isKind("invalid_response"), JSON.stringify(body));
        const { get } = apiWith(() => body);
        await assert.rejects(() => get([C1], { asOfDate: "2026-10-15" }), isKind("invalid_response"));
    }
});

test("api: client IDs must be UUIDs, since interaction-service casts them to uuid[]", async () => {
    const { get, calls } = apiWith(() => ({ items: [] }));
    await assert.rejects(() => get([C1, "not-a-uuid"], { asOfDate: "2026-10-15" }), isKind("invalid_request"));
    assert.equal(calls.length, 0);
});
