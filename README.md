# project-2026-27T1-g3-t1

## CI

GitHub Actions runs CI on pull requests targeting `main` and pushes to `main`. It installs all npm workspaces, runs their tests, validates the CloudFormation templates, and builds the frontend. Changes to `shared/` run every package's
tests, including the frontend's Node.js tests. Packages without a test script are skipped.

To run the same checks locally, install Node.js 22 and Python 3.12, then run these commands from the repository root:

```sh
npm ci
npm test --workspaces --if-present
python -m pip install cfn-lint
cfn-lint "infrastructure/**/*.yaml"
npm run build --workspace frontend
```

## Setup Guide
#### 1. Open docker desktop
#### 2. Start the existing infrastructure
```
docker start crm-users-local-postgres-1
docker compose -f documents-service/lambdas/extraction/test-env/docker-compose.yml up -d --wait
docker start crm-ingestion-local-minio crm-mock-core-banking-sftp
```
#### 3. Align `.env` files

```sh
# Run from repo root; preserve existing .env files
for dir in user-service client-service transaction-service documents-service interaction-service scoring-service frontend documents-service/lambdas/extraction transaction-service/lambdas/ingestion scoring-service/lambdas/scoring; do
  [ -f "$dir/.env" ] || cp "$dir/.env.example" "$dir/.env"
done
```

Keep the updated templates' local ports, database schemas, storage and service URLs. Replace these placeholders:

| Files | Values to configure |
|---|---|
| All API `.env` files | `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, authorized `COGNITO_SERVICE_CLIENT_IDS` |
| `user-service/.env` | `COGNITO_DOMAIN`, runtime password in `DB_SECRET_JSON`, migration password in `MIGRATION_DB_SECRET_JSON`, your `AWS_PROFILE` |
| Client, Transaction, Documents, Interaction and Scoring `.env` files | `COGNITO_TOKEN_URL`, service credentials in `SERVICE_CLIENT_SECRET_JSON` |
| `frontend/.env` | Matching `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_DOMAIN` |
| `scoring-service/lambdas/scoring/.env` (crm-scoring) | `STUB_ASSIGNED_AGENT_ID` (your userId, shown under your name in the app); `COGNITO_TOKEN_URL` and `SERVICE_CLIENT_SECRET_JSON`, the same as `scoring-service/.env` |
| `interaction-service/.env` | `COGNITO_SERVICE_CLIENT_IDS` must include the scoring service's client id (`clientId` in its `SERVICE_CLIENT_SECRET_JSON`), or crm-scoring cannot create churn tasks (403) |

Use the team's development Cognito configuration and approved service credentials. Users database passwords must match those chosen during database creation.

Check `frontend/.env.local` for conflicting overrides, then restart the APIs and frontend. Do not commit `.env` files.

#### 4. Apply database migrations
Run these commands from the **repository root**, after PostgreSQL is ready and before starting the applications. **If you have already carried out migrations, skip this step.** Run migrations when initializing a fresh database or applying new migration files.

Check database readiness:

```sh
docker exec crm-users-local-postgres-1 pg_isready -h 127.0.0.1 -U postgres -d crm
docker exec crm-extraction-test-postgres-1 pg_isready -h 127.0.0.1 -U postgres -d postgres
```

Both should report `accepting connections`.


##### User Service

Ensure `user-service/.env` contains the database configuration, runtime credentials and separate `MIGRATION_DB_SECRET_*` credentials for `users_migrator`.

```sh
npm run migrate --workspace user-service
```

The User Service migration runner tracks applied migrations and applies only pending files. It is safe to rerun.

##### Client, Transaction, Interaction and Scoring Services

These are for **fresh feature database** whose service tables have not been created. **Do not rerun the entire block against an existing migrated database.** For an existing database, apply only the new, unapplied migration files in order.

```sh
(
  set -e

  # Client Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U clients_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f client-service/migrations/001_clients.sql \
    -f client-service/migrations/002_client_deactivation.sql \
    -f client-service/migrations/003_account_deposit_and_closure.sql \
    -f client-service/migrations/004_autofill_document.sql

  # Transaction Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U transactions_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f transaction-service/migrations/001_create_ingestion_batch.sql \
    -f transaction-service/migrations/002_create_transaction.sql \
    -f transaction-service/migrations/003_create_account_summary_index.sql

  # Interaction Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U interactions_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f interaction-service/migrations/001_interaction_tables.sql \
    -f interaction-service/migrations/002_interaction_types_and_channels.sql \
    -f interaction-service/migrations/003_client_insight.sql \
    -f interaction-service/migrations/004_client_insight_status.sql

  # Scoring Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U scoring_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f scoring-service/migrations/001_scoring_tables.sql \
    -f scoring-service/migrations/002_risk_reasoning.sql \
    -f scoring-service/migrations/003_follow_up_task.sql \
    -f scoring-service/migrations/004_risk_action.sql
)
```
Scoring database already migrated up to `003`? Apply only the new file:
```sh
PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U scoring_svc -d postgres -v ON_ERROR_STOP=1 \
  -f scoring-service/migrations/004_risk_action.sql
```
These commands use the shared local database password `localdev`. If a command fails, the block stops; earlier successful service migrations remain applied. Apply only missing migrations when continuing.

#### 5. Start each application
Run the following in a separate terminal
```sh
# User Service
npm run dev --workspace user-service

#Client Service
npm run dev --workspace client-service

#Transaction Service
npm run dev --workspace transaction-service

#Documents Service
npm run dev --workspace documents-service

#Interactions Service
npm run dev --workspace interaction-service

#Scoring Service
npm run dev --workspace scoring-service

#Frontend
npm run dev --workspace frontend -- --host 127.0.0.1 --port 5173 --strictPort
```

Check Service health
```sh
for port in 3001 3002 3003 3000 3005 3004; do
  curl --fail --silent --show-error "http://localhost:$port/health"
  printf '\n'
done
```
If all services are healthy, should return:
```sh
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
```

Open `localhost:5173` and sign in using cognito

#### 6. Generate churn scores and tasks (crm-scoring)
Churn scores and churn tasks are written by the crm-scoring Lambda, not by the services above, so the Churn Risk page and the churn tasks stay empty until it runs. Locally, with every service running (step 5):

1. Give the mock bank's clients to your agent and set up `scoring-service/lambdas/scoring/.env`: see [Local run](scoring-service/lambdas/scoring/README.md#local-run).
   Already had this `.env` before this change? The copy step above skips existing files, so update it by hand: `DB_PORT=5432`, `TASK_MODE=api`, `STUB_ASSIGNED_AGENT_ID`, and the service-to-service settings (`INTERACTION_SERVICE_URL`, `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE`, `SERVICE_CLIENT_SECRET_ARN`, `SERVICE_CLIENT_SECRET_JSON`) from `.env.example`.
2. Run one scoring run:
   ```sh
   npm run run-local --workspace crm-scoring
   ```
3. Sign in as that agent. Churn Risk shows the scores, and Tasks lists a System task, "Churn Risk Task", for each High-risk client. An Admin sees the run under Audit Trail → Scoring.

Each run is a new run; the latest score per client is shown. A client keeps one open churn task, so running again does not duplicate tasks.


#### Local Port Setup
| Component | Local port |
|---|---:|
| Frontend | 5173 |
| User API | 3001 |
| Client API | 3002 |
| Transaction API | 3003 |
| Documents API | 3000 |
| Interaction API | 3005 |
| Scoring API | 3004 |
| Existing users PostgreSQL | 5433 |
| Shared integration PostgreSQL | 5432 |
| Document S3 mock | 9090 |
| Ingestion MinIO | 9100 |
| Mock banking SFTP | 2222 |
