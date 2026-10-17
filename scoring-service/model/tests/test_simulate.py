"""Tests for the training-data simulator (IDT-109).

    python -m unittest discover -s scoring-service/model/tests -v
"""
import csv
import hashlib
import importlib.util
import json
import tempfile
import unittest
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("simulate", HERE.parent / "simulate.py")
sim = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sim)

SGT = ZoneInfo("Asia/Singapore")
START, END = date(2026, 1, 1), date(2026, 6, 30)


def run(seed="t", clients=120):
    out = Path(tempfile.mkdtemp())
    sim.simulate(clients, START, END, seed, out)
    return out


def digest(folder):
    h = hashlib.sha256()
    for name in ("clients.json", "accounts.json", "transactions.csv"):
        h.update((folder / name).read_bytes())
    return h.hexdigest()


class SimulateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = run()
        cls.clients = json.loads((cls.out / "clients.json").read_text())["clients"]
        cls.accounts = json.loads((cls.out / "accounts.json").read_text())
        with open(cls.out / "transactions.csv", encoding="utf-8") as f:
            cls.rows = list(csv.DictReader(f))

    def test_same_seed_same_data_different_seed_different_data(self):
        self.assertEqual(digest(self.out), digest(run()))
        self.assertNotEqual(digest(self.out), digest(run(seed="other")))

    def test_columns_match_the_mock_bank_files(self):
        with open(self.out / "transactions.csv", encoding="utf-8") as f:
            header = f.readline().strip().split(",")
        self.assertEqual(header, sim.load_mock_bank().COLUMNS)

    def test_every_transaction_falls_inside_the_simulated_singapore_days(self):
        first = datetime.combine(START, datetime.min.time(), tzinfo=SGT)
        after = datetime.combine(END + timedelta(days=1), datetime.min.time(), tzinfo=SGT)
        for r in self.rows:
            ts = datetime.strptime(r["date"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            self.assertTrue(first <= ts < after, r["date"])

    def test_churned_clients_have_no_transactions_from_their_churn_date(self):
        last_day = defaultdict(lambda: None)
        for r in self.rows:
            ts = datetime.strptime(r["date"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            d = ts.astimezone(SGT).date()
            if last_day[r["clientId"]] is None or d > last_day[r["clientId"]]:
                last_day[r["clientId"]] = d
        churned = [c for c in self.clients if c["churnDate"]]
        self.assertTrue(churned, "some clients churn")
        for c in churned:
            if last_day[c["clientId"]] is not None:
                self.assertLess(last_day[c["clientId"]], date.fromisoformat(c["churnDate"]))

    def test_accounts_belong_to_their_client_and_close_only_on_churn(self):
        churned = {c["clientId"] for c in self.clients if c["churnDate"]}
        owner = {a["accountId"]: a["clientId"] for a in self.accounts}
        for a in self.accounts:
            self.assertIn(a["accountType"], ("Savings", "Checking", "Business"))
            self.assertEqual(a["accountStatus"], "Closed" if a["clientId"] in churned else "Active")
        for r in self.rows[:5000]:
            self.assertEqual(owner[r["accountId"]], r["clientId"])

    def test_a_realistic_share_of_clients_churn(self):
        share = sum(1 for c in self.clients if c["churnDate"]) / len(self.clients)
        self.assertTrue(0.15 <= share <= 0.5, share)


if __name__ == "__main__":
    unittest.main()
