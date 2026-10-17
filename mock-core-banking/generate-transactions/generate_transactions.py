#!/usr/bin/env python3
"""Mock core-banking: writes a daily file of dummy transactions for the CRM to ingest.

The file is the contract with the crm-ingestion Lambda (IDT-66):

    <out>/transactions_YYYYMMDD.csv   UTF-8, header row, one transaction per line
    transactionId,clientId,accountId,transactionType,amount,date,status

Standard library only (Python 3.9+), so it runs on Amazon Linux 2023 with nothing to install.
The one outside need is the operating system's time zone data (tzdata) for Asia/Singapore.

Each file covers one whole Singapore day (00:00:00 to 23:59:59 Singapore time) and is named by that
Singapore date. The timestamps inside stay ISO 8601 UTC ("...Z"), so a file for 15 October holds the
rows from 2026-10-14T16:00:00Z to 2026-10-15T15:59:59Z. Only completed days are generated, so no row
is ever in the future when ingestion runs.

Usage (dates are Singapore dates):
    python3 generate_transactions.py                      # yesterday, into ../local-outbound
    python3 generate_transactions.py --date 2026-10-04
    python3 generate_transactions.py --backfill 90        # the 90 days up to and including yesterday
    python3 generate_transactions.py --include-errors     # add deliberately bad records
    python3 generate_transactions.py --out /home/crmfeed/outbound

Rules this script keeps so ingestion accepts every normal record:
  - every timestamp falls on the file's own Singapore date
  - transactions only use Active accounts from fixtures/accounts.json, with their own clientId
  - an existing file is never rewritten (ingestion would see a new checksum and reject every
    row as a duplicate), unless --force is given
  - files are written to a .tmp name and renamed, so ingestion never reads a half-written file

Deliberately bad records (--include-errors) are identifiable: their transactionId starts with
"badbad" or "not-a-uuid". The "duplicate" case is a pair: the first row is valid, the second
reuses its transactionId and is the one ingestion rejects.
"""
import argparse
import csv
import io
import json
import math
import os
import random
import sys
import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

HERE = Path(__file__).resolve().parent
DEFAULT_ACCOUNTS = HERE.parent / "fixtures" / "accounts.json"
DEFAULT_OUT = HERE.parent / "local-outbound"

COLUMNS = ["transactionId", "clientId", "accountId", "transactionType", "amount", "date", "status"]
FILE_PREFIX = "transactions_"

# A daily file covers one Singapore day (00:00:00 to 23:59:59 Singapore time). The rows inside are
# still written in UTC. The zone is given by name, not as "+8", so the code says what it means and
# stays correct even though Singapore currently has no daylight saving.
try:
    SGT = ZoneInfo("Asia/Singapore")
except ZoneInfoNotFoundError as err:
    raise SystemExit(
        "Time zone data for Asia/Singapore is missing. Install it (Amazon Linux: dnf install -y tzdata)."
    ) from err

# "declining" clients get steadily worse from this date, reaching the full effect after DECLINE_DAYS.
DECLINE_START = date(2026, 7, 1)
DECLINE_DAYS = 180

# Expected transactions per account per day, before behaviour adjustments.
BASE_DAILY_WITHDRAWALS = {"Savings": 1.0, "Checking": 1.6, "Business": 2.2}
BASE_DAILY_DEPOSITS = {"Savings": 0.12, "Checking": 0.2, "Business": 0.6}


# ---------- helpers ----------

def money(value):
    """Decimal string with 2 places, at least 1.00."""
    return str(max(Decimal("1.00"), Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)))


def new_id(rng):
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


def poisson(rng, lam):
    """Small-lambda Poisson sample (Knuth)."""
    if lam <= 0:
        return 0
    limit, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= rng.random()
        if p <= limit:
            return k
        k += 1


def timestamp(day, seconds):
    """The UTC timestamp `seconds` after 00:00 Singapore time on the Singapore date `day`."""
    start = datetime.combine(day, time(0), tzinfo=SGT).astimezone(timezone.utc)
    return (start + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


def today_sgt():
    return datetime.now(SGT).date()


def file_name(day):
    return f"{FILE_PREFIX}{day.strftime('%Y%m%d')}.csv"


def client_profile(client_id):
    """Stable per-client numbers (salary, payday), derived from the clientId only."""
    r = random.Random(f"profile:{client_id}")
    return {"salary": r.randrange(3200, 9800, 50), "payday": r.choice([1, 15, 25, 28])}


def load_accounts(path):
    with open(path, encoding="utf-8") as f:
        accounts = json.load(f)
    if not isinstance(accounts, list) or not accounts:
        raise ValueError(f"{path} must be a non-empty list of accounts")
    return accounts


# ---------- normal activity ----------

def status_for(rng, behaviour):
    roll = rng.random()
    failed = 0.25 if behaviour == "failing" else 0.03
    pending = 0.05
    if roll < failed:
        return "Failed"
    if roll < failed + pending:
        return "Pending"
    return "Completed"


def account_day(rng, account, day, is_primary):
    """Transactions for one Active account on one Singapore day: list of (secondsIntoDay, type, amount, status)."""
    behaviour = account["behaviourType"]
    kind = account["accountType"]
    profile = client_profile(account["clientId"])
    rows = []

    progress = min(max((day - DECLINE_START).days / DECLINE_DAYS, 0.0), 1.0)
    count_factor, withdrawal_factor = 1.0, 1.0
    if behaviour == "dormant":
        count_factor = 0.02
    elif behaviour == "declining":
        count_factor = 1.0 - 0.8 * progress
        withdrawal_factor = 1.0 + 3.0 * progress

    # Salary-like deposit, once a month into the client's first account.
    if is_primary and day.day == profile["payday"] and behaviour != "dormant":
        if not (behaviour == "declining" and progress > 0.6):  # declining clients stop being paid in here
            salary = profile["salary"] * rng.uniform(0.98, 1.02)
            # Always Completed: churn scoring counts only Completed deposits toward net flow.
            rows.append((rng.randrange(3600, 4 * 3600), "Deposit", money(salary), "Completed"))

    for _ in range(poisson(rng, BASE_DAILY_DEPOSITS[kind] * count_factor)):
        rows.append((rng.randrange(6 * 3600, 22 * 3600), "Deposit", money(rng.uniform(20, 900)), status_for(rng, behaviour)))

    for _ in range(poisson(rng, BASE_DAILY_WITHDRAWALS[kind] * count_factor)):
        amount = rng.lognormvariate(3.6, 0.9) * withdrawal_factor  # mostly 10-150, occasionally larger
        rows.append((rng.randrange(0, 24 * 3600), "Withdrawal", money(min(amount, 20000)), status_for(rng, behaviour)))
    return rows


def generate_day(accounts, day, seed):
    rng = random.Random(f"{seed}:{day.isoformat()}")
    first_account = {}
    for a in accounts:
        first_account.setdefault(a["clientId"], a["accountId"])

    rows = []
    for a in accounts:
        if a.get("accountStatus") != "Active":
            continue
        for seconds, kind, amount, status in account_day(rng, a, day, first_account[a["clientId"]] == a["accountId"]):
            rows.append([new_id(rng), a["clientId"], a["accountId"], kind, amount, timestamp(day, seconds), status])
    rows.sort(key=lambda r: (r[5], r[0]))
    return rows, rng


# ---------- deliberately bad records ----------

def error_rows(accounts, day, rng):
    """One record per rule the ingestion Lambda checks. transactionId starts with badbad / not-a-uuid."""
    active = [a for a in accounts if a.get("accountStatus") == "Active"]
    a, other = active[0], next(x for x in active if x["clientId"] != active[0]["clientId"])
    when = timestamp(day, 12 * 3600)
    n = iter(range(1, 100))

    def bad_id():
        return f"badbad00-0000-4000-8000-{next(n):012d}"

    dup = bad_id()
    return [
        [bad_id(), a["clientId"], a["accountId"], "Transfer", "100.00", when, "Completed"],       # bad type
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "100.00", when, "Done"],             # bad status
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "-50.00", when, "Completed"],        # negative
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "12.5", when, "Completed"],          # 1 decimal place
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "0.00", when, "Completed"],          # zero
        [bad_id(), a["clientId"], a["accountId"], "Withdrawal", "", when, "Completed"],           # missing amount
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "100.00",
         timestamp(day - timedelta(days=1), 12 * 3600), "Completed"],                             # wrong day
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "100.00",
         timestamp(day + timedelta(days=1), 0), "Completed"],                                      # first second of the next day
        [bad_id(), a["clientId"], a["accountId"], "Deposit", "100.00",
         when.replace("Z", "+08:00"), "Completed"],                                                # not UTC
        [bad_id(), a["clientId"], new_id(rng), "Deposit", "100.00", when, "Completed"],           # unknown account
        [bad_id(), other["clientId"], a["accountId"], "Deposit", "100.00", when, "Completed"],    # wrong client
        ["not-a-uuid-1", a["clientId"], a["accountId"], "Deposit", "100.00", when, "Completed"],  # bad id
        [dup, a["clientId"], a["accountId"], "Deposit", "75.00", when, "Completed"],              # valid ...
        [dup, a["clientId"], a["accountId"], "Deposit", "75.00", when, "Completed"],              # ... duplicate
    ]


# ---------- output ----------

def render(rows):
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(COLUMNS)
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8")


def write_file(out_dir, day, content, force=False):
    """Returns 'written', 'overwritten' or 'skipped'. Atomic: .tmp then rename."""
    target = out_dir / file_name(day)
    existed = target.exists()
    if existed and not force:
        return "skipped"
    tmp = target.with_name(target.name + ".tmp")
    with open(tmp, "wb") as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o644)
    os.replace(tmp, target)
    return "overwritten" if existed else "written"


def build_file(accounts, day, seed, include_errors):
    rows, rng = generate_day(accounts, day, seed)
    if include_errors:
        rows += error_rows(accounts, day, rng)
    return render(rows), len(rows)


def parse_args(argv):
    p = argparse.ArgumentParser(description="Generate mock core-banking transaction files.")
    p.add_argument("--date", type=date.fromisoformat,
                   help="Singapore date YYYY-MM-DD of a completed day (default: yesterday, Singapore time)")
    p.add_argument("--seed", default="crm-mock-core-banking",
                   help="same seed + date gives an identical file (default: a fixed seed)")
    p.add_argument("--include-errors", action="store_true", help="append deliberately bad records")
    p.add_argument("--backfill", type=int, metavar="N",
                   help="write N daily files ending at --date (default: yesterday, Singapore time)")
    p.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"output folder (default: {DEFAULT_OUT})")
    p.add_argument("--accounts", type=Path, default=DEFAULT_ACCOUNTS, help="accounts fixture")
    p.add_argument("--force", action="store_true", help="overwrite existing files (ingestion will re-read them)")
    args = p.parse_args(argv)
    if args.backfill is not None and args.backfill < 1:
        p.error("--backfill must be at least 1")
    return args


def main(argv=None):
    args = parse_args(argv)
    today = today_sgt()
    # A file covers a whole Singapore day, so only completed days are generated: the default is yesterday.
    end = args.date or (today - timedelta(days=1))
    days = [end - timedelta(days=i) for i in range((args.backfill or 1) - 1, -1, -1)]
    if any(d > today for d in days):
        sys.exit(f"--date must not be in the future; {end} is later than today (Singapore time)")
    if any(d >= today for d in days):
        sys.exit(f"--date must be a completed Singapore day; {end} is today (Singapore time), which is not over yet")

    accounts = load_accounts(args.accounts)
    args.out.mkdir(parents=True, exist_ok=True)
    counts = {"written": 0, "overwritten": 0, "skipped": 0}
    for day in days:
        content, n = build_file(accounts, day, args.seed, args.include_errors)
        result = write_file(args.out, day, content, args.force)
        counts[result] += 1
        print(f"{result:11} {file_name(day)} ({n} records)")
    print(f"done: {counts['written']} written, {counts['overwritten']} overwritten, "
          f"{counts['skipped']} skipped (already existed) -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
