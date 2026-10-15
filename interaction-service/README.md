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

Apply `migrations/001_interaction_tables.sql` to the local database before starting the API. Do not run it against Aurora manually; production migrations are applied through the service deployment process.

## Implemented endpoints

- `POST /api/clients/{clientId}/goals`
- `GET /api/clients/{clientId}/goals`
- `PUT /api/goals/{goalId}`
- `POST /api/clients/{clientId}/interactions`
- `GET /api/clients/{clientId}/interactions`
- `GET /api/interactions/{interactionId}`
- `PUT /api/interactions/{interactionId}/status`
- `PUT /api/interactions/{interactionId}/complaint-status`
- `GET /api/agents/{agentId}/tasks`
- `PUT /api/tasks/{taskId}/status`
- `POST /api/tasks` for scoring-service system tasks
- `POST /api/interactions/complaint-counts` for scoring-service reads

All writes use `withTransaction()` and write to the service-owned `audit_log` in the same transaction. Goal progress is computed in the response and is never stored. Snapshot and case-summary endpoints are separate follow-up work; snapshot will call client-service and transaction-service through `callService()` once those APIs are deployed.
