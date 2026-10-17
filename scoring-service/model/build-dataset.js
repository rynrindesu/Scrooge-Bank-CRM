"use strict";
/**
 * Builds the training table for the churn model (IDT-109) from simulate.py's output. Offline only.
 *
 *   node scoring-service/model/build-dataset.js
 *
 * Each client is "scored" at several past dates (snapshots), exactly as the nightly Lambda would
 * score them: features come from computeFeatures() in the Lambda's own features.js, using only the
 * 90 days before the snapshot date. The label is whether the client went on to leave within the
 * next HORIZON_DAYS days. So the model learns what the run-up to leaving looks like.
 *
 *   - Snapshots are taken every SNAPSHOT_EVERY_DAYS days, starting once there are 90 days of
 *     history, at an offset that differs per client (so they don't all fall on the same dates).
 *   - The last snapshot is HORIZON_DAYS before the end of the simulation, so every label is known.
 *   - No snapshot is taken on or after a client's churn date: by then their accounts are closed
 *     and the live system would mark them Unscored.
 *
 * Reads  scoring-service/model/data/{clients.json, accounts.json, transactions.csv}
 * Writes scoring-service/model/data/training.csv  (committed: small, and train.py only needs this)
 */
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { computeFeatures, FEATURES, WINDOW_DAYS } = require("../lambdas/scoring/src/model/features");

const HORIZON_DAYS = 60;
const SNAPSHOT_EVERY_DAYS = 28;
const DATA = path.join(__dirname, "data");

function addDays(isoDate, n) {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
    return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** A stable 0..n-1 offset per client, so snapshot dates are spread out but reproducible. */
function offsetFor(clientId, n) {
    let h = 2166136261;
    for (const ch of clientId) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    return h % n;
}

function snapshotRows(client, accountIds, transactions, meta) {
    const rows = [];
    const first = addDays(meta.start, WINDOW_DAYS + offsetFor(client.clientId, SNAPSHOT_EVERY_DAYS));
    const last = addDays(meta.end, -HORIZON_DAYS + 1);
    for (let asOf = first; asOf <= last; asOf = addDays(asOf, SNAPSHOT_EVERY_DAYS)) {
        if (client.churnDate && asOf >= client.churnDate) break;
        // No complaint history is simulated yet, so 0; churn-lr-v1 doesn't use the feature.
        const features = computeFeatures(transactions, accountIds, 0, asOf);
        const label = client.churnDate && daysBetween(asOf, client.churnDate) <= HORIZON_DAYS ? 1 : 0;
        rows.push([client.clientId, asOf, label, ...FEATURES.map((f) => String(features[f]))]);
    }
    return rows;
}

async function main() {
    const { meta, clients } = JSON.parse(fs.readFileSync(path.join(DATA, "clients.json"), "utf8"));
    const accounts = JSON.parse(fs.readFileSync(path.join(DATA, "accounts.json"), "utf8"));
    const byClient = new Map(clients.map((c) => [c.clientId, c]));
    const accountsOf = new Map();
    for (const a of accounts) {
        if (!accountsOf.has(a.clientId)) accountsOf.set(a.clientId, []);
        // Every simulated account is Active until the client leaves, and no snapshot is taken after that.
        accountsOf.get(a.clientId).push(a.accountId);
    }

    const out = fs.createWriteStream(path.join(DATA, "training.csv"));
    out.write(["client_id", "as_of", "label", ...FEATURES].join(",") + "\n");

    let current = null;
    let txns = [];
    let nRows = 0;
    let nPositive = 0;
    const done = new Set();
    const flush = () => {
        if (!current) return;
        for (const row of snapshotRows(byClient.get(current), accountsOf.get(current), txns, meta)) {
            out.write(row.join(",") + "\n");
            nRows += 1;
            nPositive += row[2];
        }
        done.add(current);
    };

    const lines = readline.createInterface({ input: fs.createReadStream(path.join(DATA, "transactions.csv")) });
    let header = true;
    for await (const line of lines) {
        if (header) { header = false; continue; }
        if (!line) continue;
        const [, clientId, accountId, transactionType, amount, date, status] = line.split(",");
        if (clientId !== current) {
            flush();
            current = clientId;
            txns = [];
        }
        txns.push({ accountId, transactionType, amount, date, status });
    }
    flush();
    // Clients with no transactions at all still get snapshots (all-quiet histories).
    for (const c of clients) {
        if (!done.has(c.clientId)) {
            for (const row of snapshotRows(c, accountsOf.get(c.clientId), [], meta)) {
                out.write(row.join(",") + "\n");
                nRows += 1;
                nPositive += row[2];
            }
        }
    }
    await new Promise((resolve) => out.end(resolve));
    console.log(`${nRows} snapshots from ${clients.length} clients, ${nPositive} positive ` +
        `(${(100 * nPositive / nRows).toFixed(1)}% churn within ${HORIZON_DAYS} days) -> ${path.join(DATA, "training.csv")}`);
}

if (require.main === module) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = { snapshotRows, HORIZON_DAYS, SNAPSHOT_EVERY_DAYS };
