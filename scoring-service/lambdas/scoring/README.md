# crm-scoring Lambda

Feature 4 (churn risk prediction), scoring-service. Scores every client's churn risk nightly or when an Admin asks, and stores the result in `scoring.client_risk_score`.

```
EventBridge 03:00 SGT  {"type":"run","triggeredBy":"Scheduled"}
Admin recalculation    {"type":"run","triggeredBy":"Admin","requestedBy":"<userId>","clientId"?}
  -> crm-scoring-queue -> crm-scoring (this Lambda)
     run:  count clients (client-service), scoring_run row + start audit entry,
           queue one {"type":"page","runId","page"} per 100 clients on the same queue
     page: 1. signals (IDT-73): active accounts from client-service, pooled transaction
              signals from transaction-service, complaint counts from interaction-service
           2. riskScore + riskLevel from the churn model (no active accounts = Unscored)
           3. one transaction: client_risk_score rows + audit rows + page done + run totals;
              the last page completes the run and writes its end entry
  3 failed receives -> crm-scoring-dlq
```

Every run adds a new row per client; the latest row is the client's current score. A redelivered run message reuses its run (the run id comes from the SQS message id), and a redelivered page is not scored twice (`scoring_run_page`). Scoring never reads another service's schema: everything outside `scoring` comes from the three APIs.

Audit entries in `scoring.audit_log` (agent `system:scoring`, or the Admin's userId for an Admin run): run started and finished (start and end time, clients processed, risk-level changes), each client's score (Unscored with reason "no active accounts"), and each risk-level change (old and new level, basedOnAccountCount, triggeredBy).

## Files

| Path | What |
|---|---|
| `src/handler.js`, `src/message.js` | Entry point; checks the two message types |
| `src/run.js` | `startRun()` and `scorePage()`: the flow above |
| `src/store.js` | All SQL |
| `src/queue.js` | Queues a run's pages |
| `src/signals/` | IDT-73: active accounts, transaction signals, signals -> model features, one page |
| `src/complaints/`, `src/model/` | Complaint counts and the churn model (IDT-109) |
| `fixtures/transaction-signals.json` | Stub signals for the mock bank's 20 clients (synthetic) |
| `../../migrations/` | `scoring_run`, `scoring_run_page`, `client_risk_score` |
| `../../../infrastructure/scoring.yaml` | CloudFormation stack `crm-scoring` |

## Signals and features

`SIGNALS_SOURCE=stub` uses bundled fixtures so the Lambda runs before the services have these endpoints; `api` calls them with the scoring service token (contracts in AGENTS.md). `src/signals/derive.js` turns the pooled signals into the model's features:

| Feature | From the signals |
|---|---|
| days since last transaction | `lastTransactionDate`, capped at 90 |
| frequency trend | `recentCount / (previousCount + 1)` |
| balance trend | `recentNetFlow / (abs(previousNetFlow) + 1)`, capped at ±3 |
| failure rate | `recentFailedCount / recentCount` |

"Recent" is the last 30 days and "previous" the 30 before (`windowDays: 30`). churn-lr-v1 was trained with balance trend over prior deposits and failure rate over 90 days; the signals contract has neither, so those two are close stand-ins until transaction-service returns them.

## Tests

```
npm test --workspace crm-scoring                    # unit tests, no database
npm run test:integration --workspace crm-scoring    # real Postgres in Docker (test-env/, port 5433)
npm run build --workspace crm-scoring               # dist/ bundle + stub fixtures
```

## Deploy

See the bottom of `infrastructure/scoring.yaml`: build with `build:release`, package, deploy `crm-scoring`, then apply `scoring-service/migrations/*.sql` as `scoring_svc`. The schedule starts DISABLED.
