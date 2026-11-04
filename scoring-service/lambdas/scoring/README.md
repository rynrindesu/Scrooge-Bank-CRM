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
           2. riskScore + riskLevel from the churn model (Unscored: no active accounts, or
              no transactions ever and every account under 30 days old)
           3. High only: reasoning + suggested actions from Bedrock, or reused (IDT-76)
           4. one transaction: client_risk_score rows + audit rows + page done + run totals;
              the last page completes the run and writes its end entry
           5. after it commits, High only: follow-up task via interaction-service (IDT-77)
  3 failed receives -> crm-scoring-dlq
```

Every run adds a new row per client; the latest row is the client's current score. A redelivered run message reuses its run (the run id comes from the SQS message id), and a redelivered page is not scored twice (`scoring_run_page`). Scoring never reads another service's schema: everything outside `scoring` comes from the three APIs.

## Reasoning (IDT-76)

High-risk clients only. `src/reasoning/policy.js` reuses the previous reasoning for up to `REASONING_TTL_DAYS` (default 7), and generates new reasoning when the client has none, it is too old, the client was not High last run, the selected reasons (the model's top factors) changed, the score moved more than `REASONING_SCORE_DELTA` points (default 10), or the run is an Admin recalculation. A reused row copies the reasoning and keeps its original `reasoningGeneratedAt`, with `reasoningReused = true`. If Bedrock fails, recent reasoning is kept, otherwise it is left empty; the score is saved either way.

Bedrock only gets the score, the reason labels and the rounded signals, never a client id or personal details. `REASONING_SOURCE=stub` writes fixed sentences with no Bedrock call (local runs and demos). `BEDROCK_MODEL_ID` defaults to `apac.amazon.nova-lite-v1:0` (Amazon Nova Lite). It replaced Claude 3 Haiku, which Bedrock lists as Legacy in ap-southeast-1 and could not be enabled. Nova needs no model access agreement: a test call from ap-southeast-1 on 2026-11-01 succeeded. Nova is only offered there through the APAC cross-region inference profile (`amazon.nova-lite-v1:0` on its own is rejected), so a request may be processed in another Asia-Pacific region; it only carries the fields above. The stack's IAM policy allows the model through that profile only. Reasoning written by another model (e.g. stub text) is replaced on the next run after the switch.

## Local run

`npm run run-local --workspace crm-scoring` runs one scoring run with the real Lambda code, scoring each page directly instead of queueing it on SQS, so the Churn Risk page has scores without AWS. With the local services running (root README):

1. Give the mock bank's 20 clients and 33 accounts (`mock-core-banking/fixtures/accounts.json`) to your agent: in `client-service/tests/seed.sql`, replace the placeholder agent id with your userId (shown under your name in the app), then run it against the `clients` schema on port 5432 as `clients_svc`.
2. In this Lambda's `.env`: `DB_PORT=5432`, `SIGNALS_SOURCE=stub`, `COMPLAINT_SOURCE=stub`, `STUB_ASSIGNED_AGENT_ID=<your userId>` and `REASONING_SOURCE=stub` (no Bedrock). For churn tasks, also `TASK_MODE=api` (the default in `.env.example`), `INTERACTION_SERVICE_URL=http://localhost:3005` and the service-token settings (`COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE`, `SERVICE_CLIENT_SECRET_JSON`) from `scoring-service/.env`; that client id must be in interaction-service's `COGNITO_SERVICE_CLIENT_IDS`. Set `TASK_MODE=off` to score without creating tasks.
3. Run it, then open Churn Risk (and Tasks) in the app. Each call is a new run; the latest score per client is shown.

The Churn Risk page's Refresh scores button still needs `SCORING_QUEUE_URL`, so it only works in AWS.

## Follow-up tasks (IDT-77)

After a page's scores commit, each High-risk client without a recorded task gets `POST /api/tasks` on interaction-service (`TASK_MODE=api`) with `{ clientId, assignedAgentId, priority: "High", dueDate, notes, newHighEpisode }`. `notes` holds the reasons, reasoning and suggested actions from the score row; `newHighEpisode` is true when the client was not High in its previous score. The `Idempotency-Key` is `churnTaskKey(clientId, runDate)`, a UUID v5 of `churn-<clientId>-<runDate>`, where `runDate` is the run's UTC date from `scoring_run`, so a retried page reuses the key. interaction-service answers 201 (`created: true`, a new System task) or 200 (`created: false`, the existing task under its cooldown); both are stored on the score (`task_id`, `task_created`) and audited. `TASK_MODE=off` skips this until interaction-service is deployed.

Audit entries in `scoring.audit_log` (agent `system:scoring`, or the Admin's userId for an Admin run): run started and finished (start and end time, clients processed, risk-level changes), each client's score (Unscored with reason "no active accounts"), each risk-level change (old and new level, basedOnAccountCount, triggeredBy), for High clients the reasoning used (modelVersion, selected reasons, reasoningGeneratedAt, reasoningReused), and the follow-up task (taskId, created, assignedAgentId, trigger reason).

## Files

| Path | What |
|---|---|
| `src/handler.js`, `src/message.js` | Entry point; checks the two message types |
| `src/run.js` | `startRun()` and `scorePage()`: the flow above |
| `src/store.js` | All SQL |
| `src/queue.js` | Queues a run's pages |
| `src/reasoning/` | IDT-76: reuse rule, Bedrock (or stub) writer |
| `src/tasks.js` | IDT-77: follow-up task through interaction-service |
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
npm run test:integration --workspace crm-scoring    # real Postgres in Docker (test-env/, port 5434)
npm run build --workspace crm-scoring               # dist/ bundle + stub fixtures
```

## Deploy

See the bottom of `infrastructure/scoring.yaml`: build with `build:release`, package, deploy `crm-scoring`, then apply `scoring-service/migrations/*.sql` as `scoring_svc`. The schedule starts DISABLED.
