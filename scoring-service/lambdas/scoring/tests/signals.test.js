"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createAccountsSource, parseActiveAccountsPage, DEFAULT_STUB_AGENT_ID } = require("../src/signals/accounts");
const { createTransactionSignalsSource, parseSignalsResponse, WINDOW_DAYS, BATCH_SIZE } = require("../src/signals/transactions");
const { featuresFromSignals, inNewAccountGrace, NEW_ACCOUNT_GRACE_DAYS, NEW_ACCOUNT_REASON } = require("../src/signals/derive");
const { gatherPage, singaporeDate } = require("../src/signals");
const { computeFeatures } = require("../src/model/features");
const { scoreClient } = require("../src/model/score");
const { SignalSourceError } = require("../src/errors");

const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const C3 = "33333333-3333-4333-8333-333333333333";
const A1 = "aaaaaaaa-0000-4000-8000-000000000001";
const A2 = "aaaaaaaa-0000-4000-8000-000000000002";
const A3 = "aaaaaaaa-0000-4000-8000-000000000003";
const AGENT = "99999999-9999-4999-8999-999999999999";
const API_ENV = {
    CLIENT_SERVICE_URL: "https://api.example.test/",
    TRANSACTION_SERVICE_URL: "https://api.example.test",
    COGNITO_TOKEN_URL: "https://auth.example.test/oauth2/token",
    SERVICE_CLIENT_SECRET_ARN: "arn:aws:secretsmanager:ap-southeast-1:000000000000:secret:test",
};
const NOW = Date.parse("2026-10-24T19:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

const isKind = (source, kind) => (err) => err instanceof SignalSourceError && err.source === source && err.kind === kind;
const signal = (over = {}) => ({
    clientId: C1, lastTransactionDate: "2026-10-23T10:00:00Z", recentCount: 10, previousCount: 12,
    recentNetFlow: "250.50", previousNetFlow: "-100.00", recentFailedCount: 1, ...over,
});

function recorder(reply) {
    const calls = [];
    const callService = async (url, options) => {
        calls.push({ url, options });
        return { data: reply(url, options) };
    };
    return { calls, callService };
}

// ---------- active accounts (client-service) ----------

test("accounts api: GET /api/clients/active-accounts with page, pageSize and an optional clientId", async () => {
    const { calls, callService } = recorder(() => ({ items: [{ clientId: C1.toUpperCase(), assignedAgentId: AGENT, accountIds: [A1, A1, A2] }], page: 2, pageSize: 100, totalItems: 101 }));
    const get = createAccountsSource({ mode: "api", logger: silent, api: { env: API_ENV, callService, logger: silent } });

    const result = await get({ page: 2, pageSize: 100 });
    assert.equal(calls[0].url, "https://api.example.test/api/clients/active-accounts?page=2&pageSize=100");
    assert.equal(calls[0].options.method, "GET");
    assert.deepEqual(result, { items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [A1, A2] }], totalItems: 101, page: 2, pageSize: 100 });

    await get({ page: 1, pageSize: 1, clientId: C1 });
    assert.equal(calls[1].url, `https://api.example.test/api/clients/active-accounts?page=1&pageSize=1&clientId=${C1}`);
});

test("accounts api: an empty accountIds list is kept (the client is Unscored)", () => {
    const page = parseActiveAccountsPage({ items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [] }], totalItems: 1 });
    assert.deepEqual(page.items[0].accountIds, []);
});

test("accounts api: the oldest account's opening date is passed on, and may be absent or null", () => {
    const openedAt = "2026-10-20T01:02:03.000Z";
    const { items } = parseActiveAccountsPage({
        items: [
            { clientId: C1, assignedAgentId: AGENT, accountIds: [A1], oldestAccountOpenedAt: openedAt },
            { clientId: C2, assignedAgentId: AGENT, accountIds: [], oldestAccountOpenedAt: null },
            { clientId: C3, assignedAgentId: AGENT, accountIds: [A2] },
        ],
        totalItems: 3,
    });
    assert.equal(items[0].oldestAccountOpenedAt, openedAt);
    assert.equal("oldestAccountOpenedAt" in items[1], false);
    assert.equal("oldestAccountOpenedAt" in items[2], false, "a client-service without the field still works");
});

test("accounts api: an opening date that is not a timestamp is rejected", () => {
    for (const oldestAccountOpenedAt of ["yesterday", 1730000000, {}]) {
        const body = { items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [A1], oldestAccountOpenedAt }], totalItems: 1 };
        assert.throws(() => parseActiveAccountsPage(body), isKind("accounts", "invalid_response"));
    }
});

test("accounts api: malformed pages, bad requests, outages and missing settings each fail clearly", async () => {
    for (const body of [null, { items: "x", totalItems: 1 }, { items: [{ clientId: "nope", assignedAgentId: AGENT, accountIds: [] }], totalItems: 1 },
        { items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: ["x"] }], totalItems: 1 },
        { items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [] }, { clientId: C1, assignedAgentId: AGENT, accountIds: [] }], totalItems: 2 },
        { items: [], totalItems: -1 }]) {
        assert.throws(() => parseActiveAccountsPage(body), isKind("accounts", "invalid_response"));
    }
    const get = createAccountsSource({ mode: "api", logger: silent, api: { env: API_ENV, logger: silent, callService: async () => { throw new Error("down"); } } });
    await assert.rejects(get({ page: 1, pageSize: 100 }), isKind("accounts", "unavailable"));
    await assert.rejects(get({ page: 0, pageSize: 100 }), isKind("accounts", "invalid_request"));
    await assert.rejects(get({ page: 1, pageSize: 101 }), isKind("accounts", "invalid_request"));
    await assert.rejects(get({ page: 1, pageSize: 10, clientId: "x" }), isKind("accounts", "invalid_request"));

    assert.throws(() => createAccountsSource({ mode: "api", logger: silent, api: { env: { ...API_ENV, CLIENT_SERVICE_URL: "" }, logger: silent } }), isKind("accounts", "config"));
    assert.throws(() => createAccountsSource({ mode: "api", logger: silent, api: { env: { ...API_ENV, CLIENT_SERVICE_URL: "not a url" }, logger: silent } }), isKind("accounts", "config"));
    assert.throws(() => createAccountsSource({ mode: "", logger: silent }), isKind("accounts", "config"));
    assert.throws(() => createAccountsSource({ mode: "csv", logger: silent }), isKind("accounts", "config"));
});

test("accounts stub: the mock bank fixture, Active accounts only, paged in a stable order", async () => {
    const fixture = [
        { accountId: A1, clientId: C2, accountStatus: "Active" },
        { accountId: A2, clientId: C2, accountStatus: "Closed" },
        { accountId: A3, clientId: C1, accountStatus: "Active" },
        { accountId: "aaaaaaaa-0000-4000-8000-000000000004", clientId: C3, accountStatus: "Inactive" },
    ];
    const get = createAccountsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent, readFile: () => JSON.stringify(fixture) } });
    const first = await get({ page: 1, pageSize: 2 });
    assert.equal(first.totalItems, 3);
    assert.deepEqual(first.items, [
        { clientId: C1, assignedAgentId: DEFAULT_STUB_AGENT_ID, accountIds: [A3] },
        { clientId: C2, assignedAgentId: DEFAULT_STUB_AGENT_ID, accountIds: [A1] },
    ]);
    assert.deepEqual((await get({ page: 2, pageSize: 2 })).items, [{ clientId: C3, assignedAgentId: DEFAULT_STUB_AGENT_ID, accountIds: [] }]);
    assert.deepEqual((await get({ page: 1, pageSize: 100, clientId: C2 })).items.map((c) => c.clientId), [C2]);
});

test("accounts stub: reads the real mock bank fixture by default (20 clients)", async () => {
    const get = createAccountsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent } });
    const page = await get({ page: 1, pageSize: 100 });
    assert.equal(page.totalItems, 20);
    assert.ok(page.items.every((c) => c.accountIds.length > 0));
});

// ---------- transaction signals (transaction-service) ----------

test("signals api: POST /api/transactions/signals with windowDays and up to 100 clients per request", async () => {
    const clients = Array.from({ length: BATCH_SIZE + 1 }, (_, i) => ({ clientId: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`, accountIds: [A1, A2] }));
    const { calls, callService } = recorder((url, { body }) => ({ items: body.clients.map((c) => signal({ clientId: c.clientId })) }));
    const get = createTransactionSignalsSource({ mode: "api", logger: silent, api: { env: API_ENV, callService, logger: silent } });

    const result = await get(clients);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://api.example.test/api/transactions/signals");
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.body.windowDays, WINDOW_DAYS);
    assert.equal(calls[0].options.body.clients.length, BATCH_SIZE);
    assert.deepEqual(calls[1].options.body.clients, [clients[BATCH_SIZE]]);
    // Pooled across every active account of the client.
    assert.deepEqual(calls[0].options.body.clients[0].accountIds, [A1, A2]);
    assert.equal(result.size, BATCH_SIZE + 1);
    assert.deepEqual(result.get(clients[0].clientId), {
        lastTransactionDate: "2026-10-23T10:00:00Z", recentCount: 10, previousCount: 12, recentNetFlow: 250.5, previousNetFlow: -100, recentFailedCount: 1,
    });
});

test("signals api: a missing client, a malformed entry or an outage fails the page", async () => {
    const missing = createTransactionSignalsSource({ mode: "api", logger: silent, api: { env: API_ENV, logger: silent, callService: async () => ({ data: { items: [] } }) } });
    await assert.rejects(missing([{ clientId: C1, accountIds: [A1] }]), isKind("transactions", "invalid_response"));

    for (const over of [{ recentCount: -1 }, { recentNetFlow: 12.5 }, { recentNetFlow: "1e3" }, { lastTransactionDate: "yesterday" }, { clientId: "x" }]) {
        assert.throws(() => parseSignalsResponse({ items: [signal(over)] }), isKind("transactions", "invalid_response"));
    }
    assert.throws(() => parseSignalsResponse({ items: [signal(), signal()] }), isKind("transactions", "invalid_response"));
    assert.equal(parseSignalsResponse({ items: [signal({ lastTransactionDate: null })] }).get(C1).lastTransactionDate, null);

    const down = createTransactionSignalsSource({ mode: "api", logger: silent, api: { env: API_ENV, logger: silent, callService: async () => { throw new Error("down"); } } });
    await assert.rejects(down([{ clientId: C1, accountIds: [A1] }]), isKind("transactions", "unavailable"));
    await assert.rejects(down([{ clientId: C1, accountIds: [] }]), isKind("transactions", "invalid_request"));
    assert.throws(() => createTransactionSignalsSource({ mode: "api", logger: silent, api: { env: { ...API_ENV, COGNITO_TOKEN_URL: "" }, logger: silent } }), isKind("transactions", "config"));
});

test("signals stub: the fixture's days-ago become dates relative to now, for all 20 mock clients", async () => {
    const accounts = createAccountsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent } });
    const get = createTransactionSignalsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent, now: () => NOW } });
    const { items } = await accounts({ page: 1, pageSize: 100 });
    const result = await get(items);
    assert.equal(result.size, 20);
    for (const s of result.values()) assert.ok(s.lastTransactionDate === null || Date.parse(s.lastTransactionDate) <= NOW);

    const fixture = [{ ...signal(), lastTransactionDate: undefined, lastTransactionDaysAgo: 2 }];
    const one = createTransactionSignalsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent, now: () => NOW, readFile: () => JSON.stringify(fixture) } });
    assert.equal((await one([{ clientId: C1, accountIds: [A1] }])).get(C1).lastTransactionDate, new Date(NOW - 2 * DAY).toISOString());
    assert.throws(() => createTransactionSignalsSource({ mode: "stub", logger: silent, stub: { env: {}, logger: silent, readFile: () => "{}" } }), isKind("transactions", "config"));
});

// ---------- signals -> model features ----------

test("features: each signal is derived as the ticket defines", () => {
    const s = { lastTransactionDate: new Date(NOW - 3 * DAY).toISOString(), recentCount: 6, previousCount: 11, recentNetFlow: -500, previousNetFlow: 249, recentFailedCount: 3 };
    const f = featuresFromSignals(s, 2, NOW);
    assert.equal(f.days_since_last_txn, 3); // from lastTransactionDate
    assert.equal(f.txn_frequency_trend, 6 / 12); // recentCount vs previousCount
    assert.equal(f.net_flow_trend, -500 / 250); // recentNetFlow vs previousNetFlow
    assert.equal(f.failed_txn_rate, 3 / 6); // recentFailedCount / recentCount
    assert.equal(f.complaint_count_90d, 2);
});

test("features: no transactions, no recent activity, extreme flows and bad inputs", () => {
    const quiet = featuresFromSignals({ lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 }, 0, NOW);
    assert.deepEqual(quiet, { days_since_last_txn: 90, txn_frequency_trend: 0, net_flow_trend: 0, failed_txn_rate: 0, complaint_count_90d: 0 });

    const old = featuresFromSignals({ ...quiet, lastTransactionDate: new Date(NOW - 400 * DAY).toISOString(), recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 }, 0, NOW);
    assert.equal(old.days_since_last_txn, 90);
    const future = featuresFromSignals({ lastTransactionDate: new Date(NOW + DAY).toISOString(), recentCount: 1, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 }, 0, NOW);
    assert.equal(future.days_since_last_txn, 0);

    const drain = featuresFromSignals({ lastTransactionDate: null, recentCount: 2, previousCount: 2, recentNetFlow: -90000, previousNetFlow: 10, recentFailedCount: 5 }, 0, NOW);
    assert.equal(drain.net_flow_trend, -3);
    assert.equal(drain.failed_txn_rate, 1);

    assert.throws(() => featuresFromSignals(quiet, -1, NOW), TypeError);
    assert.throws(() => featuresFromSignals(quiet, 0, "not a date"), TypeError);
});

test("features: the same keys computeFeatures() returns, so scoreClient() scores them", () => {
    const fromSignals = featuresFromSignals({ lastTransactionDate: null, recentCount: 1, previousCount: 1, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 }, 0, NOW);
    const fromTransactions = computeFeatures([], [A1], 0, "2026-10-24");
    assert.deepEqual(Object.keys(fromSignals).sort(), Object.keys(fromTransactions).sort());
    assert.match(scoreClient(fromSignals).riskLevel, /^(Low|Med|High)$/);
});

test("grace period: only a client who has never transacted, whose oldest account is under 30 days old", () => {
    const never = { lastTransactionDate: null };
    const ago = (days) => new Date(NOW - days * DAY).toISOString();
    assert.equal(NEW_ACCOUNT_GRACE_DAYS, 30);

    assert.equal(inNewAccountGrace(never, ago(0), NOW), true, "opened today");
    assert.equal(inNewAccountGrace(never, new Date(NOW - 30 * DAY + 1).toISOString(), NOW), true, "just under 30 days");
    assert.equal(inNewAccountGrace(never, ago(30), NOW), false, "exactly 30 days is scored");
    assert.equal(inNewAccountGrace(never, ago(200), NOW), false, "an old account that was never used is scored");
    assert.equal(inNewAccountGrace(never, null, NOW), false, "no opening date, no grace period");
    assert.equal(inNewAccountGrace(never, undefined, NOW), false);
    assert.equal(inNewAccountGrace({ lastTransactionDate: ago(1) }, ago(1), NOW), false, "a new account with activity is scored");
    assert.equal(inNewAccountGrace({ lastTransactionDate: ago(89) }, ago(1), NOW), false, "a known client who opened another account is scored");
});

test("features: with no transaction ever, inactivity counts from the opening date, capped at 90", () => {
    const never = { lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 };
    const ago = (days) => new Date(NOW - days * DAY).toISOString();
    assert.equal(featuresFromSignals(never, 0, NOW, ago(40)).days_since_last_txn, 40);
    assert.equal(featuresFromSignals(never, 0, NOW, ago(400)).days_since_last_txn, 90);
    assert.equal(featuresFromSignals(never, 0, NOW).days_since_last_txn, 90, "no opening date");
    const active = { ...never, lastTransactionDate: ago(5) };
    assert.equal(featuresFromSignals(active, 0, NOW, ago(1)).days_since_last_txn, 5, "a real transaction always wins");
});

// ---------- one page ----------

function sources({ items, signals = {}, complaints = {} }) {
    const calls = { signals: [], complaints: [] };
    return {
        calls,
        getActiveAccounts: async () => ({ items, totalItems: items.length }),
        getTransactionSignals: async (clients) => {
            calls.signals.push(clients);
            return new Map(clients.map((c) => [c.clientId, signals[c.clientId]]));
        },
        getComplaintCounts: async (clientIds, options) => {
            calls.complaints.push({ clientIds, options });
            return Object.fromEntries(clientIds.map((id) => [id, complaints[id] ?? 0]));
        },
    };
}

test("page: clients without active accounts are Unscored and never sent to the other services", async () => {
    const quiet = { lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 };
    const src = sources({
        items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [A1, A2] }, { clientId: C2, assignedAgentId: AGENT, accountIds: [] }],
        signals: { [C1]: quiet },
        complaints: { [C1]: 3 },
    });
    const { totalItems, clients } = await gatherPage({ page: 1, pageSize: 100, asOf: new Date(NOW).toISOString() }, src);

    assert.equal(totalItems, 2);
    assert.deepEqual(src.calls.signals, [[{ clientId: C1, accountIds: [A1, A2] }]]);
    assert.deepEqual(src.calls.complaints[0].clientIds, [C1]);
    // 19:00 UTC on 24 Oct is 03:00 on 25 Oct in Singapore.
    assert.equal(src.calls.complaints[0].options.asOfDate, "2026-10-25");

    assert.equal(clients[0].basedOnAccountCount, 2);
    assert.equal(clients[0].complaintCount, 3);
    assert.equal(clients[0].features.complaint_count_90d, 3);
    assert.deepEqual(clients[1], { clientId: C2, assignedAgentId: AGENT, accountIds: [], basedOnAccountCount: 0, signal: null, complaintCount: null, features: null });
    assert.equal(scoreClient(clients[1].features).riskLevel, "Unscored");
});

test("page: a new client is Unscored with nothing pooled; other clients are scored as before", async () => {
    const never = { lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 };
    const ago = (days) => new Date(NOW - days * DAY).toISOString();
    const C4 = "44444444-4444-4444-8444-444444444444";
    const src = sources({
        items: [
            { clientId: C1, assignedAgentId: AGENT, accountIds: [A1], oldestAccountOpenedAt: ago(2) },
            { clientId: C2, assignedAgentId: AGENT, accountIds: [A2], oldestAccountOpenedAt: ago(40) },
            { clientId: C3, assignedAgentId: AGENT, accountIds: [A3], oldestAccountOpenedAt: ago(2) },
            { clientId: C4, assignedAgentId: AGENT, accountIds: ["aaaaaaaa-0000-4000-8000-000000000004"] },
        ],
        signals: { [C1]: never, [C2]: never, [C3]: { ...never, lastTransactionDate: ago(1), recentCount: 1 }, [C4]: never },
    });
    const { clients } = await gatherPage({ page: 1, pageSize: 100, asOf: new Date(NOW).toISOString() }, src);

    assert.equal(clients[0].features, null);
    assert.equal(clients[0].basedOnAccountCount, 0, "the database requires 0 for Unscored");
    assert.equal(clients[0].unscoredReason, NEW_ACCOUNT_REASON);
    assert.equal(scoreClient(clients[0].features).riskLevel, "Unscored");

    assert.equal(clients[1].features.days_since_last_txn, 40, "past the grace period, scored from the opening date");
    assert.equal(clients[1].basedOnAccountCount, 1);
    assert.equal(clients[2].features.days_since_last_txn, 1, "has a transaction, so scored");
    assert.equal(clients[3].features.days_since_last_txn, 90, "no opening date: as before");
    for (const c of clients.slice(1)) assert.equal(c.unscoredReason, undefined);
});

test("page: an old client who opens a new account gets no grace period, and is scored from the oldest account", async () => {
    const never = { lastTransactionDate: null, recentCount: 0, previousCount: 0, recentNetFlow: 0, previousNetFlow: 0, recentFailedCount: 0 };
    const threeYearsAgo = new Date(NOW - 3 * 365 * DAY).toISOString();
    const src = sources({
        // Two accounts, one 3 years old and one just opened: client-service reports the oldest.
        items: [{ clientId: C1, assignedAgentId: AGENT, accountIds: [A1, A2], oldestAccountOpenedAt: threeYearsAgo }],
        signals: { [C1]: never },
    });
    const { clients } = await gatherPage({ page: 1, pageSize: 100, asOf: new Date(NOW).toISOString() }, src);

    assert.equal(clients[0].unscoredReason, undefined);
    assert.equal(clients[0].basedOnAccountCount, 2);
    assert.equal(clients[0].features.days_since_last_txn, 90);
    assert.equal(scoreClient(clients[0].features).riskLevel, "High");
});

test("page: a page of Unscored clients makes no signal or complaint calls", async () => {
    const src = sources({ items: [{ clientId: C2, assignedAgentId: AGENT, accountIds: [] }] });
    await gatherPage({ page: 1, pageSize: 100, asOf: new Date(NOW).toISOString() }, src);
    assert.deepEqual(src.calls, { signals: [], complaints: [] });
    assert.equal(singaporeDate(Date.parse("2026-10-24T15:59:59Z")), "2026-10-24");
    assert.equal(singaporeDate(Date.parse("2026-10-24T16:00:00Z")), "2026-10-25");
});

test("no cross-schema query anywhere in the scoring code", () => {
    const files = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".js")) files.push(p);
    });
    walk(path.join(__dirname, "..", "src"));
    const otherSchema = /\b(users|clients|transactions|interactions|documents)\.[a-z_]+\b/;
    const sqlLines = (text) => text.split("\n").filter((line) => /\b(SELECT|INSERT|UPDATE|DELETE|JOIN|FROM)\b/.test(line));
    for (const file of files) {
        for (const line of sqlLines(fs.readFileSync(file, "utf8"))) {
            assert.doesNotMatch(line, otherSchema, `${path.relative(process.cwd(), file)}: ${line.trim()}`);
        }
    }
});
