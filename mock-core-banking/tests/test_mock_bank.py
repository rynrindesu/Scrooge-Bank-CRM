"""Tests for the mock core-banking fixture, generator and sample files.

    npm test --workspace @crm/mock-core-banking
    (or, from mock-core-banking/: python3 -m unittest discover -s tests -v)

FileRules mirrors the ingestion Lambda's row rules (transaction-service/lambdas/ingestion/
src/transaction-file/validate.js and external-checks.js), so a generated file that passes
here is a file ingestion accepts. The mock bank shares no code with the CRM, so the rules
are restated here rather than imported.

A file's day is a Singapore day: a row belongs in the file whose name is the row's Singapore date,
and the timestamps themselves are UTC ("...Z").
"""
import csv
import importlib.util
import io
import json
import re
import tempfile
import unittest
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "fixtures" / "accounts.json"
SAMPLES = ROOT / "fixtures" / "samples"

spec = importlib.util.spec_from_file_location("gen", ROOT / "generate-transactions" / "generate_transactions.py")
gen = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gen)

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
UUID_V4 = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
AMOUNT = re.compile(r"^\d{1,13}\.\d{2}$")
TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
SGT = ZoneInfo("Asia/Singapore")
HEADER = "transactionId,clientId,accountId,transactionType,amount,date,status"
FILE_NAME = re.compile(r"^transactions_(\d{8})\.csv$")

# From the Feature Implementation Specification (Account entity).
ACCOUNT_TYPES = {"Savings", "Checking", "Business"}
ACCOUNT_STATUSES = {"Active", "Inactive", "Pending", "Closed"}
BEHAVIOURS = {"active", "declining", "dormant", "failing"}

ACCOUNTS = json.loads(FIXTURE.read_text(encoding="utf-8"))
OWNER = {a["accountId"]: a["clientId"] for a in ACCOUNTS}


def row_problems(row, file_day):
    """Why ingestion would reject this row (empty list = accepted)."""
    p = []
    if any(row[c] == "" for c in gen.COLUMNS):
        p.append("missing")
    for c in ("transactionId", "clientId", "accountId"):
        if row[c] and not UUID.match(row[c]):
            p.append(f"{c} uuid")
    if row["transactionType"] not in ("Deposit", "Withdrawal"):
        p.append("type")
    if row["amount"] and (not AMOUNT.match(row["amount"]) or not re.search(r"[1-9]", row["amount"])):
        p.append("amount")
    if row["date"]:
        if not TIMESTAMP.match(row["date"]):
            p.append("timestamp")
        else:
            ts = datetime.strptime(row["date"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            if ts.astimezone(SGT).date() != file_day:
                p.append("wrong day")
            if ts > datetime.now(timezone.utc):
                p.append("future")
    if row["status"] not in ("Completed", "Pending", "Failed"):
        p.append("status")
    if row["accountId"] and UUID.match(row["accountId"] or ""):
        if row["accountId"] not in OWNER:
            p.append("unknown account")
        elif OWNER[row["accountId"]] != row["clientId"]:
            p.append("wrong client")
    return p


def read(content):
    text = content.decode("utf-8")
    return text.splitlines()[0], list(csv.DictReader(io.StringIO(text)))


class FixtureTest(unittest.TestCase):
    def test_fields_and_enums(self):
        self.assertIsInstance(ACCOUNTS, list)
        for a in ACCOUNTS:
            self.assertEqual(set(a), {"accountId", "clientId", "accountType", "accountStatus", "behaviourType"})
            self.assertRegex(a["accountId"], UUID_V4)
            self.assertRegex(a["clientId"], UUID_V4)
            self.assertIn(a["accountType"], ACCOUNT_TYPES)
            self.assertIn(a["accountStatus"], ACCOUNT_STATUSES)
            self.assertIn(a["behaviourType"], BEHAVIOURS)

    def test_unique_ids(self):
        ids = [a["accountId"] for a in ACCOUNTS]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertFalse(set(ids) & {a["clientId"] for a in ACCOUNTS})

    def test_about_20_clients_each_with_1_to_3_accounts_one_behaviour_and_an_active_account(self):
        by_client = defaultdict(list)
        for a in ACCOUNTS:
            by_client[a["clientId"]].append(a)
        self.assertTrue(18 <= len(by_client) <= 22)
        for accounts in by_client.values():
            self.assertTrue(1 <= len(accounts) <= 3)
            self.assertEqual(len({a["behaviourType"] for a in accounts}), 1)
            self.assertTrue(any(a["accountStatus"] == "Active" for a in accounts))
        self.assertEqual({a["behaviourType"] for a in ACCOUNTS}, BEHAVIOURS)


class GeneratorTest(unittest.TestCase):
    day = date(2026, 10, 4)

    def build(self, **kw):
        return gen.build_file(ACCOUNTS, kw.get("day", self.day), kw.get("seed", "s1"), kw.get("errors", False))[0]

    def test_format_matches_the_contract_and_every_row_is_accepted(self):
        content = self.build()
        self.assertFalse(content.startswith(b"\xef\xbb\xbf"), "no BOM")
        header, rows = read(content)
        self.assertEqual(header, HEADER)
        self.assertGreater(len(rows), 10)
        for r in rows:
            self.assertEqual(row_problems(r, self.day), [], r)
        ids = [r["transactionId"] for r in rows]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(all(OWNER[r["accountId"]] for r in rows))
        active = {a["accountId"] for a in ACCOUNTS if a["accountStatus"] == "Active"}
        self.assertTrue({r["accountId"] for r in rows} <= active, "only Active accounts transact")

    def test_same_seed_same_file_different_seed_different_file(self):
        self.assertEqual(self.build(seed="x"), self.build(seed="x"))
        self.assertNotEqual(self.build(seed="x"), self.build(seed="y"))

    def test_include_errors_adds_identifiable_bad_records(self):
        _, rows = read(self.build(errors=True))
        flagged = [r for r in rows if r["transactionId"].startswith(("badbad", "not-a-uuid"))]
        self.assertGreaterEqual(len(flagged), 10)
        for r in rows:
            if r not in flagged:
                self.assertEqual(row_problems(r, self.day), [], r)
        dup = Counter(r["transactionId"] for r in flagged)
        repeated = [i for i, n in dup.items() if n > 1]
        self.assertEqual(len(repeated), 1, "one duplicate pair")
        for r in flagged:
            if r["transactionId"] not in repeated:
                self.assertNotEqual(row_problems(r, self.day), [], r)

    def test_backfill_90_files_all_past_no_overwrite_ids_unique(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            gen.main(["--backfill", "90", "--out", str(out)])
            names = sorted(p.name for p in out.iterdir())
            self.assertEqual(len(names), 90)
            days = [datetime.strptime(FILE_NAME.match(n).group(1), "%Y%m%d").date() for n in names]
            today = datetime.now(SGT).date()
            self.assertEqual(days[-1], today - timedelta(days=1))
            self.assertEqual(days, [days[0] + timedelta(days=i) for i in range(90)])
            self.assertFalse(list(out.glob("*.tmp")))

            all_ids = []
            for n, d in zip(names, days):
                header, rows = read((out / n).read_bytes())
                self.assertEqual(header, HEADER)
                for r in rows:
                    self.assertEqual(row_problems(r, d), [], (n, r))
                all_ids += [r["transactionId"] for r in rows]
            self.assertEqual(len(all_ids), len(set(all_ids)), "transactionId unique across files")

            before = (out / names[-1]).read_bytes()
            (out / names[-1]).write_bytes(b"edited")
            gen.main(["--backfill", "90", "--out", str(out)])
            self.assertEqual((out / names[-1]).read_bytes(), b"edited", "existing files are never rewritten")
            gen.main(["--date", days[-1].isoformat(), "--out", str(out), "--force"])
            self.assertEqual((out / names[-1]).read_bytes(), before, "--force regenerates the same file")

    def test_backfill_refuses_future_dates(self):
        future = (datetime.now(SGT).date() + timedelta(days=1)).isoformat()
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(SystemExit):
            gen.main(["--backfill", "3", "--date", future, "--out", tmp])

    def test_only_completed_singapore_days_are_generated(self):
        today = datetime.now(SGT).date()
        yesterday = today - timedelta(days=1)
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(SystemExit):
            gen.main(["--date", (today + timedelta(days=1)).isoformat(), "--out", tmp])
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(SystemExit):
            gen.main(["--date", today.isoformat(), "--out", tmp])  # today is not over yet
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(SystemExit):
            gen.main(["--backfill", "3", "--date", today.isoformat(), "--out", tmp])
        with tempfile.TemporaryDirectory() as tmp:
            gen.main(["--date", yesterday.isoformat(), "--out", tmp])
            self.assertEqual(len(list(Path(tmp).glob("transactions_*.csv"))), 1)

    def test_default_date_is_yesterday_in_singapore(self):
        yesterday = datetime.now(SGT).date() - timedelta(days=1)
        with tempfile.TemporaryDirectory() as tmp:
            gen.main(["--out", tmp])
            names = [p.name for p in Path(tmp).glob("transactions_*.csv")]
            self.assertEqual(names, [f"transactions_{yesterday.strftime('%Y%m%d')}.csv"])

    def test_a_file_covers_exactly_one_singapore_day(self):
        # 15 Oct in Singapore is 14 Oct 16:00:00Z to 15 Oct 15:59:59Z.
        day = date(2026, 10, 15)
        self.assertEqual(gen.timestamp(day, 0), "2026-10-14T16:00:00Z")
        self.assertEqual(gen.timestamp(day, 24 * 3600 - 1), "2026-10-15T15:59:59Z")
        self.assertEqual(gen.timestamp(day + timedelta(days=1), 0), "2026-10-15T16:00:00Z")
        _, rows = read(self.build(day=day))
        times = sorted(r["date"] for r in rows)
        self.assertGreater(len(times), 10)
        self.assertGreaterEqual(times[0], "2026-10-14T16:00:00Z")
        self.assertLessEqual(times[-1], "2026-10-15T15:59:59Z")
        # The same boundaries through the row rules (the ones ingestion applies).
        base = {"transactionId": "00000000-0000-4000-8000-000000000001", "clientId": ACCOUNTS[0]["clientId"],
                "accountId": ACCOUNTS[0]["accountId"], "transactionType": "Deposit", "amount": "10.00",
                "status": "Completed"}
        for stamp, accepted in [
            ("2026-10-14T15:59:59Z", False),  # last second of 14 Oct
            ("2026-10-14T16:00:00Z", True),   # first second of 15 Oct
            ("2026-10-15T15:59:59Z", True),   # last second of 15 Oct
            ("2026-10-15T16:00:00Z", False),  # first second of 16 Oct
        ]:
            self.assertEqual(row_problems({**base, "date": stamp}, day) == [], accepted, stamp)

    def test_salary_deposits_are_always_completed(self):
        salaries = 0
        for i in range(62):
            _, rows = read(gen.build_file(ACCOUNTS, date(2026, 7, 1) + timedelta(days=i), "s1", False)[0])
            for r in rows:
                if r["transactionType"] == "Deposit" and float(r["amount"]) >= 3000:
                    salaries += 1
                    self.assertEqual(r["status"], "Completed", r)
        self.assertGreater(salaries, 10)

    def test_behaviours_show_their_patterns(self):
        stats = defaultdict(Counter)
        behaviour = {a["accountId"]: a["behaviourType"] for a in ACCOUNTS}
        start = date(2026, 7, 1)
        for i in range(120):
            d = start + timedelta(days=i)
            _, rows = read(gen.build_file(ACCOUNTS, d, "s1", False)[0])
            half = "early" if i < 60 else "late"
            for r in rows:
                b = behaviour[r["accountId"]]
                stats[b][half] += 1
                stats[b]["total"] += 1
                stats[b]["failed"] += r["status"] == "Failed"
                if r["transactionType"] == "Withdrawal":
                    stats[b]["wd_" + half] += float(r["amount"])
                    stats[b]["wdn_" + half] += 1
        clients = Counter(a["behaviourType"] for a in {a["clientId"]: a for a in ACCOUNTS}.values())
        per_client = {b: stats[b]["total"] / clients[b] for b in BEHAVIOURS}
        self.assertLess(per_client["dormant"], per_client["active"] / 10)
        self.assertGreater(stats["failing"]["failed"] / stats["failing"]["total"], 0.15)
        self.assertLess(stats["active"]["failed"] / stats["active"]["total"], 0.08)
        d = stats["declining"]
        self.assertLess(d["late"], d["early"])
        self.assertGreater(d["wd_late"] / d["wdn_late"], d["wd_early"] / d["wdn_early"])


class SamplesTest(unittest.TestCase):
    def sample(self, folder):
        files = list((SAMPLES / folder).glob("transactions_*.csv"))
        self.assertEqual(len(files), 1, folder)
        day = datetime.strptime(FILE_NAME.match(files[0].name).group(1), "%Y%m%d").date()
        header, rows = read(files[0].read_bytes())
        return day, header, rows

    def test_valid_sample_is_fully_valid(self):
        day, header, rows = self.sample("valid")
        self.assertEqual(header, HEADER)
        for r in rows:
            self.assertEqual(row_problems(r, day), [], r)

    def test_mixed_sample_has_valid_and_invalid_records(self):
        day, header, rows = self.sample("mixed")
        self.assertEqual(header, HEADER)
        results = [not row_problems(r, day) for r in rows]
        self.assertIn(True, results)
        self.assertIn(False, results)

    def test_wrong_header_sample(self):
        _, header, _ = self.sample("wrong-header")
        self.assertNotEqual(header, HEADER)


if __name__ == "__main__":
    unittest.main()
