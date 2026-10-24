#!/usr/bin/env python3
"""Figures and tables for the churn model (IDT-109), in the style of a paper's results section.

    python scoring-service/model/plot.py [--n-boot 1000] [--formats pdf,png]

Input:  data/training.csv                        (committed)
        ../lambdas/scoring/src/model/model.json  (the shipped model, scored exactly as score.js does)
        data/clients.json                        (optional, from simulate.py; needed for Figure 5 only)
Output: figures/fig1_roc_pr.*                    ROC and precision-recall curves
        figures/fig2_score_distribution.*        score distributions by outcome, with thresholds
        figures/fig3_logistic_curve.*            the fitted logistic curve against observed churn rates
        figures/fig4_coefficients.*              standardised coefficients with bootstrap 95% CIs
        figures/fig5_time_to_churn.*             mean score against days before churn
        tables/table1_data.csv                   snapshots, clients and churn rate per split
        tables/table2_metrics.csv                test metrics with bootstrap 95% CIs
        tables/table3_confusion.csv              risk level against outcome (test)
        tables/table4_coefficients.csv           coefficients, odds ratios and 95% CIs

Every number comes from the held-out test clients, except Table 4's CIs (bootstrap refits on the
training clients) and Table 1. Confidence intervals resample clients, not snapshots, because a
client's snapshots are not independent.
"""
import argparse
import csv
import importlib.util
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score, roc_curve
from sklearn.preprocessing import StandardScaler

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("train", HERE / "train.py")
train = importlib.util.module_from_spec(spec)
spec.loader.exec_module(train)

FIG_DIR = HERE / "figures"
TAB_DIR = HERE / "tables"
CLIENTS_JSON = HERE / "data" / "clients.json"
NAMES = {
    "days_since_last_txn": "Days since last transaction",
    "txn_frequency_trend": "Transaction frequency trend",
    "net_flow_trend": "Net flow trend",
    "failed_txn_rate": "Failed transaction rate",
}
SINGLE, DOUBLE = 3.5, 7.0  # column widths in inches
INK, GREY, LIGHT = "#000000", "#7f7f7f", "#c8c8c8"

plt.rcParams.update({
    "font.family": "serif",
    "font.serif": ["Times New Roman", "Times", "Liberation Serif", "STIXGeneral", "DejaVu Serif"],
    "mathtext.fontset": "stix",
    "font.size": 8,
    "axes.labelsize": 8,
    "axes.titlesize": 8,
    "legend.fontsize": 7,
    "xtick.labelsize": 7,
    "ytick.labelsize": 7,
    "axes.linewidth": 0.6,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "xtick.direction": "in",
    "ytick.direction": "in",
    "xtick.major.width": 0.6,
    "ytick.major.width": 0.6,
    "xtick.major.size": 3,
    "ytick.major.size": 3,
    "lines.linewidth": 1.0,
    "legend.frameon": False,
    "savefig.dpi": 300,
    "savefig.bbox": "tight",
    "savefig.pad_inches": 0.02,
    "pdf.fonttype": 42,
})


# ---------------------------------------------------------------- data and scoring

def load_model():
    model = json.loads(train.MODEL_JSON.read_text(encoding="utf-8"))
    assert model["features"] == train.FEATURES, "model.json and train.py disagree on the features"
    return model


def linear_predictor(model, X):
    """intercept + sum(coef * (x - mean) / std): the same weighted sum score.js computes."""
    z = (X - np.array(model["mean"])) / np.array(model["std"])
    return model["intercept"] + z @ np.array(model["coefficients"])


def sigmoid(t):
    return 1.0 / (1.0 + np.exp(-t))


def wilson(k, n, z=1.96):
    """95% Wilson interval for a proportion k/n."""
    if n == 0:
        return np.nan, np.nan
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return centre - half, centre + half


def client_groups(clients):
    """Row indices for each client, for resampling clients rather than rows."""
    order = np.argsort(clients, kind="stable")
    uniq, start = np.unique(clients[order], return_index=True)
    return np.split(order, start[1:])


def metrics_at(p, y, medium, high):
    flagged = p >= high
    tp = int((flagged & (y == 1)).sum())
    precision = tp / flagged.sum() if flagged.sum() else np.nan
    recall = tp / (y == 1).sum()
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "ROC AUC": roc_auc_score(y, p),
        "Average precision": average_precision_score(y, p),
        "Precision at High": precision,
        "Recall at High": recall,
        "F1 at High": f1,
        "Recall at Med or High": float(((p >= medium) & (y == 1)).sum() / (y == 1).sum()),
        "Share of stayers flagged Med or High": float(((p >= medium) & (y == 0)).sum() / (y == 0).sum()),
    }


def bootstrap_metrics(p, y, clients, medium, high, n_boot, rng):
    groups = client_groups(clients)
    draws = []
    for _ in range(n_boot):
        idx = np.concatenate([groups[i] for i in rng.integers(0, len(groups), len(groups))])
        if y[idx].min() == y[idx].max():
            continue
        draws.append(metrics_at(p[idx], y[idx], medium, high))
    return {k: np.nanpercentile([d[k] for d in draws], [2.5, 97.5]) for k in draws[0]}


def bootstrap_coefficients(X, y, clients, n_boot, rng):
    groups = client_groups(clients)
    coefs = []
    for _ in range(n_boot):
        idx = np.concatenate([groups[i] for i in rng.integers(0, len(groups), len(groups))])
        scaler = StandardScaler().fit(X[idx])
        lr = LogisticRegression(C=1.0, class_weight="balanced", solver="lbfgs", max_iter=1000)
        lr.fit(scaler.transform(X[idx]), y[idx])
        coefs.append(lr.coef_[0])
    return np.percentile(np.array(coefs), [2.5, 97.5], axis=0)


# ---------------------------------------------------------------- output helpers

def save(fig, name, formats):
    FIG_DIR.mkdir(exist_ok=True)
    for ext in formats:
        fig.savefig(FIG_DIR / f"{name}.{ext}")
    plt.close(fig)
    print(f"  figures/{name}.{{{','.join(formats)}}}")


def write_table(name, header, rows):
    TAB_DIR.mkdir(exist_ok=True)
    with open(TAB_DIR / f"{name}.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    widths = [max(len(str(c)) for c in col) for col in zip(header, *rows)]
    print(f"\n  tables/{name}.csv")
    for i, r in enumerate([header, *rows]):
        print("    " + "  ".join(str(c).ljust(wd) if j == 0 else str(c).rjust(wd) for j, (c, wd) in enumerate(zip(r, widths))))
        if i == 0:
            print("    " + "  ".join("-" * wd for wd in widths))


def panel_label(ax, letter):
    ax.text(-0.16, 1.04, f"({letter})", transform=ax.transAxes, fontweight="bold", va="bottom")


def threshold_lines(ax, medium, high, axis="x", label=True):
    draw = ax.axvline if axis == "x" else ax.axhline
    for t, name in ((medium, "Med"), (high, "High")):
        draw(t, color=INK, linestyle=(0, (4, 2)), linewidth=0.6)
        if label and axis == "x":
            ax.text(t, 1.0, f" {name} ({t:.2f})", transform=ax.get_xaxis_transform(), va="top", ha="left", fontsize=6.5)
        elif label:
            ax.text(1.01, t, f"{name} ({t:.2f})", transform=ax.get_yaxis_transform(), va="center", ha="left", fontsize=6.5)


# ---------------------------------------------------------------- figures

def fig_roc_pr(p, y, medium, high, auc, ap, formats):
    fig, (a, b) = plt.subplots(1, 2, figsize=(DOUBLE, 2.8))
    fpr, tpr, _ = roc_curve(y, p)
    a.plot(fpr, tpr, color=INK, label=f"Model (AUC = {auc:.3f})")
    a.plot([0, 1], [0, 1], color=GREY, linestyle=":", linewidth=0.8, label="Chance")
    prec, rec, _ = precision_recall_curve(y, p)
    b.plot(rec, prec, color=INK, label=f"Model (AP = {ap:.3f})")
    b.axhline(y.mean(), color=GREY, linestyle=":", linewidth=0.8, label=f"Prevalence ({y.mean():.3f})")
    for t, marker, name in ((medium, "s", "Med"), (high, "o", "High")):
        flag = p >= t
        tp = (flag & (y == 1)).sum()
        a.plot((flag & (y == 0)).sum() / (y == 0).sum(), tp / (y == 1).sum(), marker, color=INK, mfc="white", ms=4.5, mew=0.8, label=f"{name} threshold ({t:.2f})")
        b.plot(tp / (y == 1).sum(), tp / flag.sum(), marker, color=INK, mfc="white", ms=4.5, mew=0.8)
    a.set(xlabel="False positive rate", ylabel="True positive rate", xlim=(0, 1), ylim=(0, 1.01), aspect="equal")
    b.set(xlabel="Recall", ylabel="Precision", xlim=(0, 1), ylim=(0, 1.01), aspect="equal")
    a.legend(loc="lower right")
    b.legend(loc="upper right")
    panel_label(a, "a")
    panel_label(b, "b")
    fig.tight_layout(w_pad=3)
    save(fig, "fig1_roc_pr", formats)


def fig_distribution(p, y, medium, high, formats):
    fig, ax = plt.subplots(figsize=(SINGLE, 2.4))
    bins = np.linspace(0, 1, 26)
    for lab, colour, hatch, name in ((0, GREY, None, "Stayed"), (1, INK, None, "Churned within 60 days")):
        w = np.full((y == lab).sum(), 1 / (y == lab).sum())
        ax.hist(p[y == lab], bins=bins, weights=w, histtype="step", color=colour, linewidth=1.0,
                label=f"{name} (n = {(y == lab).sum():,})")
    ax.hist(p[y == 0], bins=bins, weights=np.full((y == 0).sum(), 1 / (y == 0).sum()), color=LIGHT, alpha=0.6, linewidth=0)
    threshold_lines(ax, medium, high)
    ax.set(xlabel="Risk score", ylabel="Proportion of snapshots", xlim=(0, 1))
    ax.set_ylim(0, ax.get_ylim()[1] * 1.08)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=2)
    save(fig, "fig2_score_distribution", formats)


def fig_logistic(t, y, medium, high, formats):
    fig, ax = plt.subplots(figsize=(SINGLE, 2.6))
    grid = np.linspace(-4, 5, 300)
    ax.plot(grid, sigmoid(grid), color=INK, label="Model score")
    edges = np.quantile(t, np.linspace(0, 1, 13))
    centres, rate, lo, hi = [], [], [], []
    for a, b in zip(edges[:-1], edges[1:]):
        m = (t >= a) & (t <= b)
        k, n = int(y[m].sum()), int(m.sum())
        centres.append(t[m].mean())
        rate.append(k / n)
        l, u = wilson(k, n)
        lo.append(k / n - l)
        hi.append(u - k / n)
    ax.errorbar(centres, rate, yerr=[lo, hi], fmt="o", color=INK, mfc="white", ms=3.5, mew=0.8,
                elinewidth=0.6, capsize=1.5, label="Observed churn rate (95% CI)")
    jitter = np.random.default_rng(0).uniform(-0.035, -0.005, len(t))
    ax.scatter(np.clip(t, -4, 5), np.where(y == 1, 1.0 - jitter, jitter), s=0.6, color=GREY, alpha=0.35, linewidths=0, rasterized=True)
    threshold_lines(ax, medium, high, axis="y")
    ax.set(xlabel=r"Linear predictor  $\beta_0 + \sum_j \beta_j z_j$", ylabel="Probability", xlim=(-4, 5), ylim=(-0.05, 1.05))
    ax.legend(loc="upper left")
    save(fig, "fig3_logistic_curve", formats)


def fig_coefficients(model, ci, formats):
    fig, ax = plt.subplots(figsize=(SINGLE, 1.8))
    coef = np.array(model["coefficients"])
    order = np.argsort(np.abs(coef))
    pos = np.arange(len(coef))
    ax.errorbar(coef[order], pos, xerr=[coef[order] - ci[0][order], ci[1][order] - coef[order]], fmt="o",
                color=INK, ms=3.5, elinewidth=0.8, capsize=2)
    ax.axvline(0, color=GREY, linewidth=0.6)
    ax.set_yticks(pos, [NAMES[model["features"][i]] for i in order])
    ax.tick_params(axis="y", length=0)
    ax.spines["left"].set_visible(False)
    ax.set_xlabel(r"Standardised coefficient $\beta_j$ (log-odds per SD)")
    ax.set_ylim(-0.6, len(coef) - 0.4)
    save(fig, "fig4_coefficients", formats)


def fig_time_to_churn(as_of, p, test_clients, medium, high, formats):
    meta = json.loads(CLIENTS_JSON.read_text(encoding="utf-8"))
    churn = {c["clientId"]: c["churnDate"] for c in meta["clients"]}
    days = np.array([(date.fromisoformat(churn[c]) - date.fromisoformat(d)).days if churn.get(c) else -1
                     for c, d in zip(test_clients, as_of)])
    fig, ax = plt.subplots(figsize=(SINGLE, 2.4))
    edges = np.arange(0, 211, 15)
    x, mean, lo, hi = [], [], [], []
    for a, b in zip(edges[:-1], edges[1:]):
        m = (days > a) & (days <= b)
        if m.sum() < 10:
            continue
        s = p[m]
        se = s.std(ddof=1) / np.sqrt(m.sum())
        x.append((a + b) / 2)
        mean.append(s.mean())
        lo.append(s.mean() - 1.96 * se)
        hi.append(s.mean() + 1.96 * se)
    ax.fill_between(x, lo, hi, color=LIGHT, linewidth=0)
    ax.plot(x, mean, "o-", color=INK, ms=3, mfc="white", mew=0.8, label="Churned clients (mean, 95% CI)")
    stay = p[days == -1]
    se = stay.std(ddof=1) / np.sqrt(len(stay))
    ax.axhspan(stay.mean() - 1.96 * se, stay.mean() + 1.96 * se, color=LIGHT, alpha=0.6, linewidth=0)
    ax.axhline(stay.mean(), color=GREY, linewidth=0.8, label="Stayed (mean)")
    ax.axvspan(0, 60, color="#efefef", linewidth=0, zorder=0)
    ax.text(30, 0.02, "label = 1", ha="center", fontsize=6.5, color=GREY)
    threshold_lines(ax, medium, high, axis="y")
    ax.set(xlabel="Days before churn", ylabel="Mean risk score", xlim=(edges[-1], 0), ylim=(0, 1))
    ax.legend(loc="upper left")
    save(fig, "fig5_time_to_churn", formats)


# ---------------------------------------------------------------- main

def main(argv=None):
    ap = argparse.ArgumentParser(description="Figures and tables for the churn model.")
    ap.add_argument("--n-boot", type=int, default=1000, help="bootstrap resamples for the test metrics (default 1000)")
    ap.add_argument("--n-boot-coef", type=int, default=200, help="bootstrap refits for the coefficient CIs (default 200)")
    ap.add_argument("--formats", default="pdf,png", help="comma-separated figure formats (default pdf,png)")
    args = ap.parse_args(argv)
    formats = [f.strip() for f in args.formats.split(",") if f.strip()]
    rng = np.random.default_rng(train.SEED)

    model = load_model()
    medium, high = model["thresholds"]["medium"], model["thresholds"]["high"]
    clients, X, y = train.load(train.DATA)
    with open(train.DATA, encoding="utf-8") as f:
        as_of = np.array([r["as_of"] for r in csv.DictReader(f)])
    parts = train.split_by_client(clients, train.SEED)
    test = parts["test"]
    t = linear_predictor(model, X[test])
    p = sigmoid(t)
    yt = y[test]

    print("Figures")
    m = metrics_at(p, yt, medium, high)
    fig_roc_pr(p, yt, medium, high, m["ROC AUC"], m["Average precision"], formats)
    fig_distribution(p, yt, medium, high, formats)
    fig_logistic(t, yt, medium, high, formats)
    coef_ci = bootstrap_coefficients(X[parts["train"]], y[parts["train"]], clients[parts["train"]], args.n_boot_coef, rng)
    fig_coefficients(model, coef_ci, formats)
    if CLIENTS_JSON.exists():
        fig_time_to_churn(as_of[test], p, clients[test], medium, high, formats)
    else:
        print("  figures/fig5_time_to_churn skipped: run simulate.py first (it needs data/clients.json)")

    print("\nTables")
    write_table("table1_data", ["Split", "Clients", "Snapshots", "Churned within 60 days", "Churn rate"], [
        [name.capitalize() if name != "val" else "Validation", len(set(clients[mask])), int(mask.sum()),
         int(y[mask].sum()), f"{y[mask].mean():.3f}"]
        for name, mask in (("train", parts["train"]), ("val", parts["val"]), ("test", test))
    ])

    ci = bootstrap_metrics(p, yt, clients[test], medium, high, args.n_boot, rng)
    write_table("table2_metrics", ["Metric", "Estimate", "95% CI low", "95% CI high"],
                [[k, f"{v:.3f}", f"{ci[k][0]:.3f}", f"{ci[k][1]:.3f}"] for k, v in m.items()])

    levels = train.level(p, medium, high)
    rows = []
    for lab, name in ((1, "Churned within 60 days"), (0, "Stayed")):
        sel = yt == lab
        counts = [int((sel & (levels == lv)).sum()) for lv in ("Low", "Med", "High")]
        rows.append([name, *(f"{c} ({c / sel.sum():.1%})" for c in counts), int(sel.sum())])
    write_table("table3_confusion", ["Actual", "Low", "Med", "High", "Total"], rows)

    write_table("table4_coefficients",
                ["Feature", "Mean", "SD", "Coefficient", "95% CI low", "95% CI high", "Odds ratio per SD"],
                [[NAMES[f], f"{model['mean'][i]:.3f}", f"{model['std'][i]:.3f}", f"{model['coefficients'][i]:+.3f}",
                  f"{coef_ci[0][i]:+.3f}", f"{coef_ci[1][i]:+.3f}", f"{np.exp(model['coefficients'][i]):.3f}"]
                 for i, f in enumerate(model["features"])]
                + [["Intercept", "", "", f"{model['intercept']:+.3f}", "", "", ""]])
    print(f"\nModel {model['modelVersion']}, test set: {len(set(clients[test]))} clients, {int(test.sum())} snapshots. "
          f"CIs: {args.n_boot} client bootstrap resamples (metrics), {args.n_boot_coef} refits (coefficients).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
