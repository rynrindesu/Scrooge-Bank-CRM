# scoring-service (Feature 4: churn risk)

Two parts, one schema (`scoring`):

| Part | Where | Does |
|---|---|---|
| Churn-score API | `src/` (ECS, stack `crm-scoring-service`) | Reads scores; queues Admin recalculations |
| `crm-scoring` Lambda | `lambdas/scoring/` (stack `crm-scoring`) | Scores clients nightly and on request; see its README |

## API

| Endpoint | Who | Returns |
|---|---|---|
| `GET /api/clients/{clientId}/churn-score` | Agent (own clients), Admin | The client's newest score. 404 if never scored |
| `POST /api/scoring/recalculate` | Admin | `202 { "status": "queued" }`: a run for every Active client |
| `POST /api/clients/{clientId}/churn-score/recalculate` | Admin | `202 { "status": "queued" }`. 404 unknown client, 409 if not Active |
| `GET /api/agents/{agentId}/churn-scores?riskLevel=high` | Agent (own list), Admin | Current scores of that Agent's clients, highest risk first |
| `GET /api/admin/churn-scores?riskLevel=high` | Admin | Current scores across all Agents |

- **Score fields:**
  - `clientId`, `assignedAgentId`, `riskLevel` (`Low`, `Med`, `High`, `Unscored`)
  - `riskScore`: the probability, 0 to 1. `null` when the client is Unscored.
  - Unscored means no active accounts, or a new client: no transactions ever and a newest active account under 30 days old. `basedOnAccountCount` is 0 either way, because nothing was pooled.
  - `basedOnAccountCount`, `modelVersion`, `calculatedAt`
  - High only: `reasons`, `suggestedActions` and `reasoning`
- **Lists:** `?riskLevel=` ignores case. `?page=` and `?pageSize=` (default 20, max 100) return `{ items, page, pageSize, totalItems }`.
- **What "current" means:** each client's newest score, unless it is older than the last completed full run. That drops clients the last run left out, such as deactivated ones.
- **Agent access:** client-service (`GET /api/clients/{clientId}`, service token) says who a client is assigned to now, so a reassigned client follows its new Agent straight away.
- **Recalculation** sends the Lambda's `run` message to `crm-scoring-queue`. That's the same path the nightly schedule uses.
- **Audit:** every read writes a `Read` row in `scoring.audit_log`. The Lambda audits runs, level changes, reasoning and tasks.

## Run locally

Copy `.env.example` to `.env`. It runs on port 3004 against the shared local PostgreSQL (port 5432). Apply the scoring migrations once, as `scoring_svc`:

```sh
PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U scoring_svc -d postgres -v ON_ERROR_STOP=1 --single-transaction \
  -f scoring-service/migrations/001_scoring_tables.sql \
  -f scoring-service/migrations/002_risk_reasoning.sql \
  -f scoring-service/migrations/003_follow_up_task.sql
npm run dev --workspace scoring-service
```

Locally, without `SCORING_QUEUE_URL`, the recalculate endpoints return 503. To produce scores, run the Lambda (`lambdas/scoring/README.md`).

## Tests

```sh
npm test --workspace scoring-service                    # API, with fakes
npm run test:integration --workspace scoring-service    # SQL against PostgreSQL in Docker (port 5434 must be free)
```

## Deploy

Deploy after `crm-compute`, `crm-security` and `crm-scoring`. The commands are at the bottom of `infrastructure/scoring-service.yaml`.
