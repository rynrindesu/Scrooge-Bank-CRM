"use strict";
/**
 * Integration test of the database duplicate check against a REAL PostgreSQL, with the real migrations.
 *
 * The server is a throwaway one this test starts and removes itself (see isolated-postgres.js): its own
 * data directory under the temp folder and its own port on 127.0.0.1. It never connects to, or changes,
 * any PostgreSQL that is already running, such as one on port 5432. Nothing is left behind.
 *
 * Needs the PostgreSQL server programs installed (initdb, pg_ctl, postgres). It does not need Docker.
 *   npm run test:integration:db --workspace @crm/ingestion
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resetConfigForTests } = require("@crm/shared/config");
const { query, closePool } = require("@crm/shared/db");
const { findExistingTransactionIds } = require("../../src/db/transactions");
const { createAccountLookup } = require("../../src/accounts");
const { readTransactionFile } = require("../../src/transaction-file");
const { applyExternalChecks } = require("../../src/transaction-file/external-checks");
const { startIsolatedPostgres } = require("./isolated-postgres");

const MIGRATIONS = path.resolve(__dirname, "../../../../migrations");
const ACCOUNTS_FIXTURE = path.join(__dirname, "..", "fixtures", "accounts.json");

const CLIENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const id = (n) => `abcdef00-0000-4000-8000-${String(n).padStart(12, "0")}`; // hex letters, so case matters

const ENV_NAMES = ["DB_HOST", "DB_PORT", "DB_NAME", "DB_SCHEMA", "DB_SECRET_ARN", "DB_SECRET_JSON", "DB_POOL_MAX", "DB_SSL"];
let server;
let savedEnv;

/** Put a transaction into the table, with just the columns it needs. */
async function insertTransaction(transactionId, { schema = "transactions" } = {}) {
    await query(
        `INSERT INTO ${schema}.transaction (transaction_id, client_id, account_id, transaction_type, amount, date, status)
         VALUES ($1, $2, $3, 'Deposit', 10.00, '2026-10-04T08:30:00Z', 'Completed')`,
        [transactionId, CLIENT, ACCOUNT],
    );
}

test.before(async () => {
    server = await startIsolatedPostgres();

    savedEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
    Object.assign(process.env, {
        DB_HOST: server.host,
        DB_PORT: String(server.port),
        DB_NAME: "postgres",
        DB_SCHEMA: "transactions",
        DB_SECRET_ARN: "local:DB_SECRET_JSON",
        DB_SECRET_JSON: JSON.stringify({ username: "postgres", password: "unused-with-trust-auth" }),
        DB_POOL_MAX: "1",
    });
    delete process.env.DB_SSL;
    resetConfigForTests();

    // The real migrations, in order, exactly as written. (The schema itself belongs to the database team's setup SQL.)
    await query("CREATE SCHEMA transactions");
    const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort();
    assert.ok(files.length >= 2, "the migrations are found");
    for (const file of files) await query(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
});

test.after(async () => {
    await closePool();
    for (const [name, value] of Object.entries(savedEnv || {})) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    resetConfigForTests();
    if (server) {
        const { dataDir } = server;
        server.stop();
        assert.ok(!fs.existsSync(path.dirname(dataDir)), "the server's directory is gone");
    }
});

test("the server really is the isolated one: its own port, its own data directory, in the temp folder", { timeout: 30000 }, async () => {
    assert.notEqual(server.port, 5432);
    assert.equal((await query("SHOW port")).rows[0].port, String(server.port));
    assert.equal((await query("SELECT inet_server_port() AS port")).rows[0].port, server.port);

    const dataDirectory = (await query("SHOW data_directory")).rows[0].data_directory;
    assert.equal(fs.realpathSync(dataDirectory), fs.realpathSync(server.dataDir));
    assert.ok(fs.realpathSync(dataDirectory).startsWith(fs.realpathSync(os.tmpdir())), "under the temp folder");
    assert.ok(!fs.realpathSync(dataDirectory).startsWith(path.resolve(__dirname, "../../../../..")), "outside the repository");
});

test("the real migrations were applied: both tables exist in the transactions schema", { timeout: 30000 }, async () => {
    const { rows } = await query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'transactions' ORDER BY table_name",
    );
    assert.deepEqual(rows.map((r) => r.table_name), ["ingestion_batch", "transaction"]);
});

test("the connection reaches the transaction table without naming the schema (search_path = DB_SCHEMA)", { timeout: 30000 }, async () => {
    assert.equal((await query("SHOW search_path")).rows[0].search_path, "transactions");
    assert.equal((await query("SELECT count(*)::int AS n FROM transaction")).rows[0].n, 0);
});

test("finds exactly the ids that exist, whatever case they are written in", { timeout: 30000 }, async () => {
    await insertTransaction(id(1));
    await insertTransaction(id(2));

    const existing = await findExistingTransactionIds([id(1), id(2).toUpperCase(), id(3), id(4)]);
    assert.deepEqual([...existing].sort(), [id(1), id(2)]);
    assert.deepEqual([...(await findExistingTransactionIds([id(3), id(4)]))], []);
});

test("one query serves a whole file, however large", { timeout: 60000 }, async () => {
    const counted = [];
    const countingQuery = (text, params) => {
        counted.push(text);
        return query(text, params);
    };
    const ids = Array.from({ length: 3000 }, (_, i) => id(1000 + i));
    await insertTransaction(ids[10]);
    await insertTransaction(ids[2999]);

    const existing = await findExistingTransactionIds(ids, { query: countingQuery });
    assert.equal(counted.length, 1, "a single database round trip");
    assert.deepEqual([...existing].sort(), [ids[10], ids[2999]].sort());
});

test("an empty list needs no database at all", { timeout: 30000 }, async () => {
    const calls = [];
    const existing = await findExistingTransactionIds([], { query: async (...args) => calls.push(args) });
    assert.equal(existing.size, 0);
    assert.equal(calls.length, 0);
});

test("only the transactions schema counts: a same-named table elsewhere is ignored", { timeout: 30000 }, async () => {
    await query("CREATE TABLE public.transaction (transaction_id uuid PRIMARY KEY)");
    await query("INSERT INTO public.transaction (transaction_id) VALUES ($1)", [id(50)]);
    assert.equal((await findExistingTransactionIds([id(50)])).size, 0);
});

test("a database error reaches the caller unchanged", { timeout: 30000 }, async () => {
    // Ids are validated as UUIDs long before this point; if one slipped through, the failure must be loud.
    await assert.rejects(findExistingTransactionIds(["not-a-uuid"]), (err) => err.code === "22P02");
});

test("a CSV checked against the real table: an existing transaction is rejected on its original row", { timeout: 30000 }, async () => {
    await insertTransaction(id(70));

    const header = "transactionId,clientId,accountId,transactionType,amount,date,status";
    const row = (txn) => [txn, CLIENT, ACCOUNT, "Deposit", "10.00", "2026-10-04T08:30:00Z", "Completed"].join(",");
    const content = Buffer.from([header, row(id(69)), row(id(70)), "short,row", row(id(71))].join("\n") + "\n");

    const read = readTransactionFile(content, { fileDate: "2026-10-04", now: new Date("2026-10-06T12:00:00Z") });
    const lookupAccounts = createAccountLookup({
        mode: "stub",
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stub: { fixturePath: ACCOUNTS_FIXTURE },
    });
    const result = await applyExternalChecks(read, { lookupAccounts, findExistingIds: (ids) => findExistingTransactionIds(ids) });

    assert.deepEqual(result.accepted.map((r) => r.rowNumber), [1, 4]);
    assert.deepEqual(result.rejected, [
        { row: 2, transactionId: id(70), reasons: ["transactionId: already exists"] },
        { row: 3, transactionId: null, reasons: ["row: expected 7 fields but found 2"] },
    ]);
});
