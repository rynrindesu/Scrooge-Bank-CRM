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

The service listens on port `3000` by default. Local Postgres should expose the `interactions` schema and use the credentials in the uncommitted `.env`.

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

All writes use `withTransaction()` and write to the service-owned `audit_log` in the same transaction. Complaint stages advance from Open to Investigating to Resolved to Closed; a resolved complaint may resume investigation. Closing a complaint resolves its interaction and completes linked open tasks. Goal progress is computed in the response and is never stored. Snapshot and case-summary endpoints are separate follow-up work; snapshot calls client-service and transaction-service through `callService()`.
