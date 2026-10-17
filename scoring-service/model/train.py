#!/usr/bin/env python3
"""Trains, evaluates and exports the churn model (IDT-109). Offline only, never deployed.

    python scoring-service/model/train.py [--trained-at 2026-10-20T00:00:00Z]

Input:  scoring-service/model/data/training.csv  (from build-dataset.js)
Output: scoring-service/lambdas/scoring/src/model/model.json        the model the Lambda bundles
        scoring-service/lambdas/scoring/tests/fixtures/parity.json   held-out rows + scikit-learn's
                                                                     probabilities, for the Node test
        the metrics section of scoring-service/model/README.md

Method
  - Clients are split 60 / 20 / 20 into train / validation / test (all of a client's snapshots stay
    together, so the test set is clients the model has never seen).
  - StandardScaler + LogisticRegression (L2, class_weight="balanced"), fitted on train only.
  - Thresholds are chosen on validation: "high" maximises F1 for "churns within 60 days",
    "medium" is the highest threshold below it that still catches at least 90% of churners.
  - The test set is used once, for the reported metrics.
"""
import argparse
import csv
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_score, recall_score, roc_auc_score
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).resolve().parent
LAMBDA = HERE.parent / "lambdas" / "scoring"
DATA = HERE / "data" / "training.csv"
MODEL_JSON = LAMBDA / "src" / "model" / "model.json"
PARITY_JSON = LAMBDA / "tests" / "fixtures" / "parity.json"
README = HERE / "README.md"

MODEL_VERSION = "churn-lr-v1"
FEATURES = ["days_since_last_txn", "txn_frequency_trend", "net_flow_trend", "failed_txn_rate"]
SEED = 109
MEDIUM_RECALL_TARGET = 0.90  # Med is a watch list: catch at least 90% of churners at Med or High (validation set)
PARITY_ROWS = 600


def load(path):
    with open(path, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    clients = np.array([r["client_id"] for r in rows])
    X = np.array([[float(r[f]) for f in FEATURES] for r in rows])
    y = np.array([int(r["label"]) for r in rows])
    return clients, X, y


def split_by_client(clients, seed):
    unique = np.array(sorted(set(clients)))
    order = np.random.RandomState(seed).permutation(len(unique))
    n = len(unique)
    groups = {"train": unique[order[: int(0.6 * n)]],
              "val": unique[order[int(0.6 * n): int(0.8 * n)]],
              "test": unique[order[int(0.8 * n):]]}
    return {k: np.isin(clients, v) for k, v in groups.items()}


def choose_thresholds(p, y):
    grid = np.round(np.arange(0.05, 0.96, 0.01), 2)
    high = max((t for t in grid if t >= 0.5), key=lambda t: (f1_score(y, p >= t, zero_division=0), t))
    medium_options = [t for t in grid if t < high and recall_score(y, p >= t, zero_division=0) >= MEDIUM_RECALL_TARGET]
    medium = max(medium_options) if medium_options else 0.3
    return float(medium), float(high)


def level(p, medium, high):
    return np.where(p >= high, "High", np.where(p >= medium, "Med", "Low"))


def evaluate(p, y, medium, high):
    levels = level(p, medium, high)
    table = {str(actual): {lv: int(((y == actual) & (levels == lv)).sum()) for lv in ("Low", "Med", "High")}
             for actual in (0, 1)}
    return {
        "auc": round(float(roc_auc_score(y, p)), 4),
        "highPrecision": round(float(precision_score(y, p >= high, zero_division=0)), 4),
        "highRecall": round(float(recall_score(y, p >= high, zero_division=0)), 4),
        "medOrHighRecall": round(float(recall_score(y, p >= medium, zero_division=0)), 4),
        "levelTable": {"churned": table["1"], "stayed": table["0"]},
        "testSnapshots": int(len(y)),
        "testChurnRate": round(float(y.mean()), 4),
    }


def update_readme(metrics, model):
    block = "\n".join([
        "<!-- metrics:start (written by train.py, do not edit by hand) -->",
        f"Model `{model['modelVersion']}`, trained {model['trainedAt']} on {model['training']['snapshots']} "
        f"snapshots from {model['training']['clients']} simulated clients "
        f"({model['training']['churnRate'] * 100:.1f}% churn within {model['horizonDays']} days).",
        "",
        "Held-out test set (clients the model never saw):",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| ROC AUC | {metrics['auc']:.3f} |",
        f"| Precision at High | {metrics['highPrecision']:.3f} |",
        f"| Recall at High | {metrics['highRecall']:.3f} |",
        f"| Recall at Med or High | {metrics['medOrHighRecall']:.3f} |",
        "",
        f"Thresholds (chosen on the validation set): Low < {model['thresholds']['medium']} ≤ Med < "
        f"{model['thresholds']['high']} ≤ High.",
        "",
        "Risk level vs what actually happened (test snapshots):",
        "",
        "| Actual \\ Predicted | Low | Med | High |",
        "|---|---|---|---|",
        *[f"| {name} | {row['Low']} | {row['Med']} | {row['High']} |"
          for name, row in (("Churned within 60 days", metrics["levelTable"]["churned"]),
                            ("Stayed", metrics["levelTable"]["stayed"]))],
        "",
        "Coefficients (on standardised features; positive = raises risk):",
        "",
        "| Feature | Coefficient |",
        "|---|---|",
        *[f"| {f} | {c:+.3f} |" for f, c in zip(model["features"], model["coefficients"])],
        "<!-- metrics:end -->",
    ])
    text = README.read_text(encoding="utf-8")
    new, n = re.subn(r"<!-- metrics:start.*?<!-- metrics:end -->", lambda _: block, text, flags=re.S)
    if n != 1:
        raise SystemExit("README.md needs exactly one <!-- metrics:start --> ... <!-- metrics:end --> block")
    README.write_text(new, encoding="utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Train and export the churn model.")
    ap.add_argument("--trained-at", default=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    args = ap.parse_args(argv)

    clients, X, y = load(DATA)
    parts = split_by_client(clients, SEED)

    scaler = StandardScaler().fit(X[parts["train"]])
    model = LogisticRegression(C=1.0, class_weight="balanced", solver="lbfgs", max_iter=1000)  # L2 is the default
    model.fit(scaler.transform(X[parts["train"]]), y[parts["train"]])

    def proba(mask):
        return model.predict_proba(scaler.transform(X[mask]))[:, 1]

    medium, high = choose_thresholds(proba(parts["val"]), y[parts["val"]])
    p_test = proba(parts["test"])
    metrics = evaluate(p_test, y[parts["test"]], medium, high)

    exported = {
        "modelVersion": MODEL_VERSION,
        "trainedAt": args.trained_at,
        "features": FEATURES,
        "mean": [float(v) for v in scaler.mean_],
        "std": [float(v) for v in scaler.scale_],  # scale_, not np.std: 1.0 for a constant feature
        "coefficients": [float(v) for v in model.coef_[0]],
        "intercept": float(model.intercept_[0]),
        "thresholds": {"medium": medium, "high": high},
        "metrics": {k: metrics[k] for k in ("auc", "highPrecision", "highRecall", "medOrHighRecall")},
        "horizonDays": 60,
        "windowDays": 90,
        "training": {"clients": int(len(set(clients))), "snapshots": int(len(y)),
                     "churnRate": round(float(y.mean()), 4), "seed": SEED,
                     "split": "60/20/20 by client (train/validation/test)", "data": "synthetic (simulate.py)"},
    }
    MODEL_JSON.parent.mkdir(parents=True, exist_ok=True)
    MODEL_JSON.write_text(json.dumps(exported, indent=2) + "\n", encoding="utf-8")

    # Held-out rows for the Node parity test: features as they appear in the CSV, and the exact
    # probability scikit-learn gives them.
    test_idx = np.flatnonzero(parts["test"])
    pick = np.random.RandomState(SEED).choice(test_idx, size=min(PARITY_ROWS, len(test_idx)), replace=False)
    pick.sort()
    probs = model.predict_proba(scaler.transform(X[pick]))[:, 1]
    PARITY_JSON.parent.mkdir(parents=True, exist_ok=True)
    PARITY_JSON.write_text(json.dumps({
        "modelVersion": MODEL_VERSION,
        "rows": [{"features": dict(zip(FEATURES, map(float, X[i]))), "probability": float(pr)}
                 for i, pr in zip(pick, probs)],
    }) + "\n", encoding="utf-8")

    update_readme(metrics, exported)
    print(json.dumps({"thresholds": exported["thresholds"], **metrics}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
