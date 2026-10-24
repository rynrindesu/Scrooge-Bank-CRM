# Churn model (Feature 4, IDT-109)

A logistic regression that estimates how likely a client is to **leave the bank within the next 60 days**, from their last 90 days of transactions. Training happens offline here, in Python. The trained model is a small JSON file of coefficients (`../lambdas/scoring/src/model/model.json`) that the scoring Lambda bundles and scores with plain JavaScript: a weighted sum and a sigmoid, with no ML library.

| Path | What |
|---|---|
| `simulate.py` | Synthetic client histories with churn events (the training data) |
| `build-dataset.js` | Turns those histories into the training table, using the Lambda's own `features.js` |
| `train.py` | Trains, evaluates, writes `model.json`, the parity fixture and the metrics below |
| `check-live.js` | Scores the mock bank's 20 real fixture clients, as a sanity check |
| `data/training.csv` | The training table (committed; the raw simulation is not) |
| `../lambdas/scoring/src/model/features.js` | The one feature implementation, shared by training and the Lambda |
| `../lambdas/scoring/src/model/score.js` | `scoreClient()`: riskScore, riskLevel, topFactors |
| `../lambdas/scoring/src/complaints/` | `getComplaintCounts()`: complaint counts from a stub fixture or interaction-service (not used by the model yet, see below) |

## The data is synthetic

There is no real churn history, so `simulate.py` creates it: **2,000 made-up clients over 12 months** (16 Oct 2025 to 15 Oct 2026, seed `109`). About 30% of them leave on a known date. In the run-up to leaving, which lasts 1–5 months and varies per client, they wind down:

- fewer transactions
- bigger withdrawals
- the salary stops arriving (most of them)
- more failed payments (some of them)
- for about 30% of them, activity stops almost completely well before the account is closed

About 12% leave with little warning. The rest stay, and about a third of those have a temporary slowdown that recovers, so not every dip means leaving. Clients who keep hitting failed payments are more likely to leave (55% against 30%).

Normal day-to-day activity uses the **mock core-banking generator's own parameters** (salary range and payday, how often deposits and withdrawals happen, amounts, Pending rate, Singapore-day timestamps), so the training data looks like the transactions the live system scores. The mock bank's own output and fixture are not changed.

## Labels

Each client is scored at several past dates, about every 4 weeks once 90 days of history exist. Each snapshot is one training row:

- **features**: computed by `features.js` from the 90 days before that date only;
- **label = 1** if the client left within the 60 days after that date, otherwise 0.

No snapshot is taken on or after a client's churn date. The last snapshot is 60 days before the end of the simulation, so every label is known. The result is about 13,900 rows, 8% of them positive.

## Features

All features are computed over the 90 whole Singapore days before the scoring date (Asia/Singapore day boundaries), pooling **active accounts only**, as the spec requires.

| Feature | Definition | Shown to agents as |
|---|---|---|
| `days_since_last_txn` | Days since the latest Completed transaction, capped at 90 | No recent transactions |
| `txn_frequency_trend` | Completed count in the last 30 days ÷ (average monthly count in the prior 60 days + 1) | Fewer transactions than usual |
| `net_flow_trend` | (Completed deposits − withdrawals) in the last 30 days ÷ (average monthly deposits in the prior 60 days + 1), **capped at ±3** | More money going out than coming in |
| `failed_txn_rate` | Failed ÷ all transactions in the 90 days (0 if none) | Many failed transactions |

`net_flow_trend` stands in for the spec's "balance trend", because the data has transactions, not balances. The ±3 cap exists because a client with almost no deposits would otherwise reach values in the thousands from a single withdrawal.

### Complaint count: wired in, not yet used

The ticket's fifth feature, `complaint_count_90d`, is computed but **not used by `churn-lr-v1`**. Complaints come from interaction-service, which doesn't exist yet, and training on made-up complaint numbers would only teach the model a pattern we invented.

What is in place:

- `computeFeatures(transactions, activeAccountIds, complaintCount, asOfDate)` takes the count and returns it as `complaint_count_90d`. Scoring ignores it, because it isn't in the model's `features`.
- `getComplaintCounts(clientIds, { asOfDate })` in `../lambdas/scoring/src/complaints/` returns `{ clientId: count }`, with 0 for clients with no complaints. `COMPLAINT_SOURCE` picks the source:
  - `stub` reads `../lambdas/scoring/fixtures/complaint-counts.json` (or `COMPLAINTS_FIXTURE_PATH`): synthetic counts for the mock bank's 20 clients.
  - `api` calls interaction-service with `callService()`: `POST {INTERACTION_SERVICE_URL}/api/interactions/complaint-counts` with `{ since, clientIds }` (up to 100 per request), where `since` is the start of the same 90-day window as the other features. It returns `{ items: [{ clientId, complaintCount }] }`. The endpoint has no end date, so complaints after 00:00 on the scoring date are counted too (at most a couple of hours for the nightly run).
- `build-dataset.js` passes 0, since the simulation has no complaints.

To start using complaints: give `simulate.py` complaint histories (or use real ones), pass them in `build-dataset.js`, add `COMPLAINT_FEATURE` to `FEATURES` in `features.js` and in `train.py`, retrain, and bump to `churn-lr-v2`. `score.js` already has the label "Recent complaints".

## Results

<!-- metrics:start (written by train.py, do not edit by hand) -->
Model `churn-lr-v1`, trained 2026-10-18T00:00:00Z on 13857 snapshots from 2000 simulated clients (8.4% churn within 60 days).

Held-out test set (clients the model never saw):

| Metric | Value |
|---|---|
| ROC AUC | 0.835 |
| Precision at High | 0.542 |
| Recall at High | 0.560 |
| Recall at Med or High | 0.852 |

Thresholds (chosen on the validation set): Low < 0.35 ≤ Med < 0.71 ≤ High.

Risk level vs what actually happened (test snapshots):

| Actual \ Predicted | Low | Med | High |
|---|---|---|---|
| Churned within 60 days | 41 | 81 | 155 |
| Stayed | 1445 | 896 | 131 |

Coefficients (on standardised features; positive = raises risk):

| Feature | Coefficient |
|---|---|
| days_since_last_txn | +0.253 |
| txn_frequency_trend | -1.067 |
| net_flow_trend | -0.431 |
| failed_txn_rate | +0.289 |
<!-- metrics:end -->

How to read this:
- **High** is precise enough to act on: it creates a task for the agent once the Lambda exists.
- **Med** is a watch list. Its threshold is set to catch at least 90% of churners at Med or above, so it also includes many clients who stay.
- `riskScore` is the model's probability. `class_weight="balanced"` treats churners and stayers as equally common, so the score ranks clients rather than giving a calibrated real-world churn rate.

## Known limitations

- **Synthetic data.** The model has learned the patterns `simulate.py` puts in, so it shows the pipeline works end to end, not that it would predict real churn. With real history, retrain on that (see below).
- **Active accounts only.** Following the spec, closed accounts are left out. A client who closes two of three accounts before leaving is a strong warning sign the model can't see.
- **Leaving with little warning** (about 12% of churners) is mostly missed. Those clients look normal until shortly before they go.
- **No complaints** (above), no balances and no demographic data.
- **Linear model.** Each feature adds to the risk independently, which keeps `topFactors` easy to explain.

## Sanity check against the live mock bank

```
npm run backfill --workspace @crm/mock-core-banking
node scoring-service/model/check-live.js
```

This scores the mock bank's 20 fixture clients through the same `features.js` and `score.js` the Lambda will use. As of 18 Oct 2026, all 4 dormant clients came out **High**, declining clients **High/Med** (their decline grows over the coming weeks), and failing clients **Low/Med** with "Many failed transactions". Most active clients were **Low**. The fixture's `behaviourType` is only printed for comparison; the model never sees it.

## Retraining

From the repo root:

```
python -m pip install -r scoring-service/model/requirements.txt
python scoring-service/model/simulate.py        # about 30 s; writes data/ (not committed)
node scoring-service/model/build-dataset.js     # writes data/training.csv
python scoring-service/model/train.py           # writes model.json, the parity fixture and the Results above
npm test --workspace crm-scoring                # parity, threshold, Unscored and topFactors tests
```

The same seed gives the same `training.csv` and the same model; only `trainedAt` changes (`--trained-at` fixes it).

**Bump `MODEL_VERSION` in `train.py`** (`churn-lr-v1` → `churn-lr-v2`) whenever the model changes: new features, new data, new thresholds. Every ClientRiskScore stores the version that produced it, so old and new scores can be told apart. If you add a feature, add it to `FEATURES` in `features.js` (with a test), to `FEATURES` in `train.py` and to `FACTOR_LABELS` in `score.js`.
