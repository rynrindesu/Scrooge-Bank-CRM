"use strict";
/**
 * Sanity check (IDT-109): scores the mock bank's real 20 fixture clients with the trained model,
 * using the live code path (the complaint stub, features.js and score.js), and shows the result next
 * to each client's behaviour type. Run it after training to see what the demo will show.
 *
 *   npm run backfill --workspace @crm/mock-core-banking        # 90 days into local-outbound
 *   node scoring-service/model/check-live.js [--as-of YYYY-MM-DD] [--dir <folder>]
 *
 * Defaults: --dir mock-core-banking/local-outbound, --as-of the day after the newest file.
 * Expect active clients mostly Low, failing ones higher, declining and dormant ones Med or High.
 * (behaviourType is only for this printout: the model never sees it.)
 */
const fs = require("node:fs");
const path = require("node:path");
const { computeFeatures } = require("../lambdas/scoring/src/model/features");
const { scoreClient } = require("../lambdas/scoring/src/model/score");
const { createComplaintSource } = require("../lambdas/scoring/src/complaints");

const REPO = path.join(__dirname, "..", "..");

function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i === -1 ? fallback : process.argv[i + 1];
}

async function main() {
    const dir = path.resolve(arg("--dir", path.join(REPO, "mock-core-banking", "local-outbound")));
    const accounts = JSON.parse(fs.readFileSync(path.join(REPO, "mock-core-banking", "fixtures", "accounts.json"), "utf8"));
    const files = fs.readdirSync(dir).filter((f) => /^transactions_\d{8}\.csv$/.test(f)).sort();
    if (files.length === 0) {
        console.error(`No transactions_YYYYMMDD.csv files in ${dir}. Run the mock bank backfill first.`);
        process.exit(1);
    }
    const newest = files[files.length - 1].slice(13, 21);
    const dayAfter = new Date(Date.UTC(+newest.slice(0, 4), +newest.slice(4, 6) - 1, +newest.slice(6, 8) + 1));
    const asOf = arg("--as-of", dayAfter.toISOString().slice(0, 10));

    const byClient = new Map();
    for (const f of files) {
        const [header, ...lines] = fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n");
        const cols = header.split(",");
        for (const line of lines) {
            const cells = line.split(",");
            const t = Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
            if (!byClient.has(t.clientId)) byClient.set(t.clientId, []);
            byClient.get(t.clientId).push(t);
        }
    }

    const clients = new Map();
    for (const a of accounts) {
        if (!clients.has(a.clientId)) clients.set(a.clientId, { behaviour: a.behaviourType, active: [] });
        if (a.accountStatus === "Active") clients.get(a.clientId).active.push(a.accountId);
    }

    console.log(`as of ${asOf} (${files.length} daily files from ${dir})\n`);
    // The stub fixture's synthetic counts, through the same interface the Lambda will use.
    const getComplaintCounts = createComplaintSource({ mode: "stub", logger: { info() {}, error: console.error } });
    const complaints = await getComplaintCounts([...clients.keys()], { asOfDate: asOf });

    console.log("client    behaviour  complaints  level     score  top factors");
    const order = ["active", "failing", "declining", "dormant"];
    const rows = [...clients].sort((a, b) => order.indexOf(a[1].behaviour) - order.indexOf(b[1].behaviour));
    for (const [clientId, c] of rows) {
        const features = computeFeatures(byClient.get(clientId) || [], c.active, complaints[clientId.toLowerCase()], asOf);
        const s = scoreClient(features);
        const score = s.riskScore === null ? "-" : s.riskScore.toFixed(3);
        console.log(`${clientId.slice(0, 8)}  ${c.behaviour.padEnd(9)}  ${String(complaints[clientId.toLowerCase()]).padStart(10)}  ${s.riskLevel.padEnd(8)}  ${score.padStart(5)}  ` +
            s.topFactors.map((f) => f.label).join("; "));
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
