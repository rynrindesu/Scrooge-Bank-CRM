#!/usr/bin/env python3
"""Synthetic client histories for training the churn model (IDT-109). Offline only, never deployed.

Simulates about a year of daily transactions for a few thousand made-up clients. Some of them leave
the bank on a known date; in the weeks or months before that they wind down (fewer transactions,
bigger withdrawals, the salary stops arriving, sometimes more failed payments). The rest stay, with
ordinary ups and downs. The churn dates are the training labels: the model learns what the run-up
to leaving looks like, not which "type" of client someone is.

Normal day-to-day activity (salary range and payday, how many deposits and withdrawals, amounts,
Pending rate, timestamps on Singapore days) comes from the mock core-banking generator, so the
training data looks like the transactions the live system will score. The mock bank's own output,
fixture and tests are not touched.

    python scoring-service/model/simulate.py                 # 2,000 clients, 12 months, seed 109
    python scoring-service/model/simulate.py --clients 200   # a quick small run

Writes to scoring-service/model/data/ (not committed, see .gitignore):
    clients.json        one entry per client: clientId, churnDate (Singapore date or null), traits
    accounts.json       accounts, in the same shape as the mock bank fixture
    transactions.csv    every transaction, grouped by client and sorted by time, same columns as the
                        mock bank's daily files
"""
import argparse
import csv
import importlib.util
import json
import random
import sys
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
GENERATOR = REPO / "mock-core-banking" / "generate-transactions" / "generate_transactions.py"
DEFAULT_OUT = HERE / "data"

ACCOUNT_TYPES = ["Savings", "Checking", "Business"]
PENDING_RATE = 0.05


def load_mock_bank():
    """The mock bank generator as a module, for its activity parameters and helpers."""
    spec = importlib.util.spec_from_file_location("mock_bank_generator", GENERATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---------- one client's life ----------

def make_client(rng, index, start, end, mb):
    """Random traits and (maybe) a churn date for one client."""
    client_id = mb.new_id(rng)
    n_accounts = rng.choices([1, 2, 3], weights=[50, 35, 15])[0]
    accounts = [{"accountId": mb.new_id(rng), "clientId": client_id, "accountType": ACCOUNT_TYPES[i]}
                for i in range(n_accounts)]

    friction = rng.random() < 0.12  # clients who keep hitting failed payments
    quiet = rng.random() < 0.01     # clients who barely use the account but never leave
    traits = {
        "activity": 0.05 if quiet else min(max(rng.lognormvariate(0, 0.35), 0.4), 2.0),
        "hasSalary": (not quiet) and rng.random() < 0.9,
        "failRate": rng.uniform(0.12, 0.30) if friction else rng.uniform(0.01, 0.05),
        "friction": friction,
        "quiet": quiet,
    }

    churn = None
    if not quiet and rng.random() < (0.55 if friction else 0.30):
        days = (end - start).days
        churn_date = start + timedelta(days=rng.randint(120, days))
        abrupt = rng.random() < 0.12  # some clients leave with little warning
        churn = {
            "date": churn_date,
            "leadDays": rng.randint(5, 25) if abrupt else rng.randint(45, 150),
            # Many accounts go quiet well before they are formally closed: from this point in the
            # run-up activity all but stops (None = the client stays active right to the end).
            "silentFrom": rng.uniform(0.3, 0.7) if (not abrupt and rng.random() < 0.3) else None,
            "depth": rng.uniform(0.6, 0.95),       # how far activity falls by the end
            "shape": rng.uniform(0.6, 1.6),        # how early in the run-up it falls
            "withdrawalGrowth": rng.uniform(0.5, 3.0),
            "salaryCut": rng.uniform(0.2, 0.8) if rng.random() < 0.8 else None,
            "failGrowth": rng.uniform(0.05, 0.25) if rng.random() < 0.35 else 0.0,
        }

    dip = None
    if churn is None and not quiet and rng.random() < 0.35:
        # A temporary slowdown (travel, a busy month) that recovers: not every dip means leaving.
        length = rng.randint(20, 70)
        dip_start = start + timedelta(days=rng.randint(0, (end - start).days - length))
        dip = {"start": dip_start, "length": length, "depth": rng.uniform(0.3, 0.7)}

    return {"clientId": client_id, "accounts": accounts, "traits": traits, "churn": churn, "dip": dip}


def day_factors(client, day):
    """(count factor, withdrawal factor, salary paid?, failure rate) for one day, or None once gone."""
    t, churn, dip = client["traits"], client["churn"], client["dip"]
    count, withdrawal, salary, fail = t["activity"], 1.0, t["hasSalary"], t["failRate"]

    if churn:
        if day >= churn["date"]:
            return None
        lead_start = churn["date"] - timedelta(days=churn["leadDays"])
        if day >= lead_start:
            p = (day - lead_start).days / churn["leadDays"]
            count *= 1.0 - churn["depth"] * p ** churn["shape"]
            if churn["silentFrom"] is not None and p >= churn["silentFrom"]:
                count *= 0.03
                salary = False
            withdrawal *= 1.0 + churn["withdrawalGrowth"] * p
            if churn["salaryCut"] is not None and p > churn["salaryCut"]:
                salary = False
            fail = min(fail + churn["failGrowth"] * p, 0.6)

    if dip:
        into = (day - dip["start"]).days
        if 0 <= into < dip["length"]:
            # Triangular dip: deepest in the middle, back to normal at both ends.
            count *= 1.0 - dip["depth"] * (1.0 - abs(2.0 * into / dip["length"] - 1.0))

    return count, withdrawal, salary, fail


def status(rng, fail_rate):
    roll = rng.random()
    if roll < fail_rate:
        return "Failed"
    if roll < fail_rate + PENDING_RATE:
        return "Pending"
    return "Completed"


def client_transactions(rng, client, start, end, mb):
    """All of one client's transactions, oldest first, as rows in the mock bank's column order."""
    profile = mb.client_profile(client["clientId"])
    primary = client["accounts"][0]["accountId"]
    rows = []
    day = start
    while day <= end:
        factors = day_factors(client, day)
        if factors is None:
            break
        count, withdrawal_factor, salary, fail = factors
        for account in client["accounts"]:
            kind = account["accountType"]
            events = []
            if salary and account["accountId"] == primary and day.day == profile["payday"]:
                pay = profile["salary"] * rng.uniform(0.98, 1.02)
                events.append((rng.randrange(3600, 4 * 3600), "Deposit", mb.money(pay), "Completed"))
            for _ in range(mb.poisson(rng, mb.BASE_DAILY_DEPOSITS[kind] * count)):
                events.append((rng.randrange(6 * 3600, 22 * 3600), "Deposit",
                               mb.money(rng.uniform(20, 900)), status(rng, fail)))
            for _ in range(mb.poisson(rng, mb.BASE_DAILY_WITHDRAWALS[kind] * count)):
                amount = min(rng.lognormvariate(3.6, 0.9) * withdrawal_factor, 20000)
                events.append((rng.randrange(0, 24 * 3600), "Withdrawal", mb.money(amount), status(rng, fail)))
            for seconds, kind_, amount, st in events:
                rows.append([mb.new_id(rng), client["clientId"], account["accountId"], kind_, amount,
                             mb.timestamp(day, seconds), st])
        day += timedelta(days=1)
    rows.sort(key=lambda r: (r[5], r[0]))
    return rows


# ---------- output ----------

def simulate(n_clients, start, end, seed, out_dir):
    mb = load_mock_bank()
    out_dir.mkdir(parents=True, exist_ok=True)
    clients, accounts = [], []
    churners = 0
    n_rows = 0
    with open(out_dir / "transactions.csv", "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(mb.COLUMNS)
        for i in range(n_clients):
            rng = random.Random(f"{seed}:client:{i}")
            client = make_client(rng, i, start, end, mb)
            rows = client_transactions(rng, client, start, end, mb)
            writer.writerows(rows)
            n_rows += len(rows)
            churn_date = client["churn"]["date"].isoformat() if client["churn"] else None
            churners += churn_date is not None
            clients.append({
                "clientId": client["clientId"],
                "churnDate": churn_date,
                "traits": {**client["traits"], "churnLeadDays": client["churn"]["leadDays"] if client["churn"] else None,
                           "dip": bool(client["dip"])},
            })
            status_at_end = "Closed" if churn_date else "Active"
            accounts += [{**a, "accountStatus": status_at_end} for a in client["accounts"]]

    meta = {"seed": seed, "start": start.isoformat(), "end": end.isoformat(),
            "clients": n_clients, "churners": churners, "transactions": n_rows}
    (out_dir / "clients.json").write_text(json.dumps({"meta": meta, "clients": clients}, indent=1) + "\n",
                                          encoding="utf-8")
    (out_dir / "accounts.json").write_text(json.dumps(accounts, indent=1) + "\n", encoding="utf-8")
    return meta


def parse_args(argv):
    p = argparse.ArgumentParser(description="Simulate client histories with churn events for training.")
    p.add_argument("--clients", type=int, default=2000)
    p.add_argument("--months", type=int, default=12, help="length of history (default 12)")
    p.add_argument("--end", type=date.fromisoformat, default=date(2026, 10, 15),
                   help="last simulated Singapore day (default 2026-10-15, fixed so runs are reproducible)")
    p.add_argument("--seed", default="109")
    p.add_argument("--out", type=Path, default=DEFAULT_OUT)
    return p.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    start = args.end - timedelta(days=round(args.months * 365 / 12) - 1)
    meta = simulate(args.clients, start, args.end, args.seed, args.out)
    print(f"{meta['clients']} clients ({meta['churners']} churn), {meta['transactions']} transactions, "
          f"{meta['start']} to {meta['end']} -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
