# Interaction Service

Feature 5 API for interactions, financial goals, tasks and complaint lifecycle management.

## Local development

Run from the repository root:

```powershell
npm install
Copy-Item interaction-service/.env.example interaction-service/.env
npm test --workspace interaction-service
node --env-file=interaction-service/.env interaction-service/src/server.js
```

The example environment sets the API port to `3005`, leaving `3000` for
documents-service. Without `PORT`, the server defaults to `3000`. Local Postgres
should expose the `interactions` schema and use the credentials in the
uncommitted `.env`.

For the full local stack, use the shared integration database on port `5432`.
For standalone interaction development, `docker-compose.dev.yml` instead
publishes its separate database on port `5435`; set `DB_PORT=5435` in `.env`
when using that database. These are separate databases with separate data.

Apply `migrations/001_interaction_tables.sql` and `migrations/002_interaction_types_and_channels.sql` to the local database before starting the API. The shared schema setup creates `interactions.audit_log`; the service migrations create the feature tables. Do not run migrations against Aurora manually; production migrations are applied through the service deployment process.

Agent profile routes verify client assignment by calling client-service. Configure the real user pool and frontend client IDs, `CLIENT_SERVICE_URL`, `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE`, and `SERVICE_CLIENT_SECRET_ARN`. The client-service `COGNITO_SERVICE_CLIENT_IDS` allowlist must include the service app client ID. `AUTH_SKIP_ACTIVE_CHECK=true` skips only the active-user lookup; it does not skip token validation or client-assignment checks.

## Implemented endpoints

- `POST /api/clients/{clientId}/goals`
- `GET /api/clients/{clientId}/goals`
- `PUT /api/goals/{goalId}`
- `POST /api/clients/{clientId}/interactions`
- `GET /api/clients/{clientId}/interactions`
- `GET /api/interactions/{interactionId}`
- `PUT /api/interactions/{interactionId}/status`
- `PUT /api/clients/{clientId}/interactions/{interactionId}/complaint-status`
- `GET /api/clients/{clientId}/tasks`
- `POST /api/clients/{clientId}/tasks`
- `GET /api/agents/{agentId}/tasks`
- `PUT /api/tasks/{taskId}/status`
- `POST /api/tasks` for scoring-service system tasks
- `POST /api/interactions/complaint-counts` for scoring-service reads
- `GET /api/admin/interactions` — Admin rollup, filterable by agentId, type, status (outcome), complaintStatus
- `GET /api/clients/{clientId}/snapshot` — Assembled client snapshot (profile, accounts, recent transactions, interactions, goals)
- `GET /api/clients/{clientId}/case-summary` — Returns cached Bedrock case summary if fresh; otherwise queues generation and returns 202

All writes use `withTransaction()` and write to the service-owned `audit_log` in the same transaction. Goal progress is computed in the response and is never stored.

### Snapshot

Requires `CLIENT_SERVICE_URL` and `TRANSACTION_SERVICE_URL`. Calls client-service for the profile (required; throws if unreachable), then in parallel fetches accounts and recent transactions via `callService()` and reads the 10 most recent interactions and all goals from the local DB. Sections that fail are returned as `null` and named in `unavailable`. Agents are restricted to their own assigned clients; Admins may access any. Writes one `Read` audit row.

### Case summary

Requires `CLIENT_SERVICE_URL` and `CASE_SUMMARY_QUEUE_URL`. Serves the cached `client_insight` row if it is under 24 hours old and no newer interaction exists. Otherwise queues a generation request to SQS (FIFO, deduplication keyed on `clientId` + latest interaction timestamp) and returns `202 { "status": "queued" }`. Agents are restricted to their own assigned clients. Writes one `Read` audit row in both the cache-hit and queued paths.
