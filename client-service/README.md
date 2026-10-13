# Client Service

Implemented: `GET /api/clients` (IDT-64), `GET /api/clients/:clientId` (IDT-60), and public `GET /health`. Both client endpoints require an active, signed-in Agent. Admin and service callers are currently rejected.

`POST /api/clients` is not implemented. IDT-58 depends on agreeing document confirmation, trusted actor identity and failure recovery with Documents Service. Accounts belong to the account owner; verification does not create one.

## Code flow

- `src/server.js`: checks configuration/database availability, opens the HTTP listener and closes connections on shutdown.
- `src/app.js`: verifies authentication, requires the Agent role, validates query parameters and calls the client operations.
- `src/clients.js`: queries PostgreSQL using the verified Agent ID. A profile read holds a row share lock while its Read audit commits. Audit/commit failure prevents the profile response.

Assignment uses `assigned_agent_id`; `created_by` is historical. A missing or inaccessible profile returns the same 404. Profile responses include identity and income fields; the list only includes summary fields. Responses use `Cache-Control: no-store`.

## Local configuration

From the repository root, run `npm install` to register the workspace. Copy `client-service/.env.example` to `client-service/.env` and replace placeholders locally.

Before starting, apply `infrastructure/sql setup-clients.sql` as the approved database administrator, then apply `migrations/001_clients.sql` once inside a transaction. These commands are not run automatically at application startup.

The runtime connects as `clients_svc`, not the database administrator. The current users-only Compose setup does not automatically create the client tables or set the clients_svc password.

| Setting | Meaning |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | The database this process will actually use. Local data does not sync to Aurora. |
| `DB_SCHEMA=clients` | Selects the Client Service schema, including its audit table. |
| `DB_SECRET_ARN=local:DB_SECRET_JSON` | Reads the database login from the local environment value. |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` | Existing pool and frontend client used to verify the Agent's access token. |
| `USER_SERVICE_URL` | Address used to check whether the Agent is still active. |
| `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE` | Where the backend obtains its own service token; scope is `crm/internal`. |
| `SERVICE_CLIENT_SECRET_ARN` | Credentials for that backend service token, separate from the Agent's login. |
| `COGNITO_SERVICE_CLIENT_IDS` | Identifies machine callers so they cannot be mistaken for human Agents. |
| `CORS_ALLOWED_ORIGINS` | Browser frontend origins allowed to read responses. |

The default authentication checks User Service on every protected request. User Service must accept the configured machine client and internal scope on its user-status endpoint. Do not disable this check to hide a configuration error.

After configuration, from the repository root:

```sh
npm run dev --workspace client-service
```

The template listens locally on port 3002. In an eventual container, configure`HOST=0.0.0.0`. For Aurora, use the writer endpoint, actual Secrets Manager ARNs,`DB_SSL=true`, and `DB_SSL_CA` pointing to the trusted RDS CA bundle. The ECS task role needs permission to read the specified secrets (and decrypt them when required). Database network access and the PostgreSQL login are separate from those AWS permissions. No infrastructure has been deployed by this change.

## Requests

- `GET /api/clients?limit=20&offset=0` returns
`{ items, limit, offset, hasMore }`. Limit is 1–100; offset is 0–1,000,000.
Unknown filters, duplicate query parameters and invalid numbers return 400.
Sorting is newest creation first, with client ID breaking ties. Offset pages
can shift if data is created or reassigned between requests.

- `GET /api/clients/:clientId` returns the profile object after committing its
Read audit. A malformed UUID returns 400. Authentication failures return 401;
disallowed roles return 403. Both routes accept a Cognito access token in the
`Authorization: Bearer ...` header.

## Tests

```sh
npm test --workspace client-service
```

The default run checks HTTP authentication, roles, validation and unsupported
writes using test token claims; it does not call Cognito or AWS.

The PostgreSQL test additionally requires a fresh disposable database named
`clients_api_test`, with setup and migration already applied, accessible through
a private Unix socket at `/tmp/crm-client-api.<suffix>` on port 55440. Set
`CLIENT_TEST_SOCKET` to that directory when running the same command. It inserts
test fixtures as `clients_svc`; never use a project database. Without the socket
setting, this integration test is explicitly skipped.

