# transaction-service

Feature 3 (Transactions). Read APIs over the `transactions` schema, which the `crm-ingestion`
Lambda (`lambdas/ingestion/`) fills from the daily core-banking files.

Status: the routes below are implemented and tested. The Express app, auth, health check and error
handling come from `@crm/shared`.

## Routes

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/health` | public | Health check |
| GET | `/api/admin/ingestion-batches?status=&from=&to=&page=&pageSize=` | Admin | Ingestion batch history (one batch = one ingested file), newest first |
| GET | `/api/admin/ingestion-batches/{batchId}` | Admin | One batch with its checksum and per-record rejection reasons |
| GET | `/api/transactions/ingest/status?since=` | Admin | Follows a run just asked for: the Admin-triggered batches that started since `since` (an ISO 8601 UTC time, at most 15 minutes ago), newest first, at most 100, as `{ items }` in the list's shape. The Ingestion Runs window checks it every few seconds until the run's batches appear. No audit entry (see below) |
| GET | `/api/admin/transactions?status=&transactionType=&clientId=&accountId=&from=&to=&page=&pageSize=` | Admin | Transactions across all clients, newest first by transaction date. Each row also has `currency`, the currency of its account: one call to client-service per page (`POST /api/accounts/lookup`), `null` if client-service cannot answer. Other transaction endpoints do not return it, since a client's page already has its accounts |
| GET | `/api/admin/transactions/audit-logs?entityId=&agentId=&crudAction=&from=&to=&includeAuditReads=&page=&pageSize=` | Admin | This service's audit trail (`transactions.audit_log`), newest first, for the Admin Audit page. Served by the shared `listAuditLogs()` handler (filters and paging as in `/shared/README.md`). Each view is itself audited |
| GET | `/api/clients/{clientId}/transactions?status=&transactionType=&accountId=&from=&to=&page=&pageSize=` | Agent (client assigned to them), Admin, or an internal service | One client's transactions across all their accounts, newest first by transaction date |
| GET | `/api/clients/{clientId}/transactions/summary?days=&accountId=` | Agent (client assigned to them), or Admin | One client's money in and out over the last `days` Singapore days (default 30, at most 90): `totalDeposits`, `totalWithdrawals`, `netFlow` and a `daily` list with every day of the window. Completed transactions only. Service tokens are refused |
| GET | `/api/accounts/{accountId}/transactions?status=&transactionType=&from=&to=&page=&pageSize=` | Agent (client assigned to them), or Admin | One account's transactions, newest first by transaction date |
| GET | `/api/transactions/{transactionId}` | Agent (client assigned to them), or Admin | One transaction, with its ingestion source file and ingestion time |
| POST | `/api/transactions/account-summaries` | Service token only (client-service) | Body `{ "accountIds": [...] }` (1 to 100 UUIDs). Per account, the totals client-service needs to work out a balance: `netFlow` (Completed deposits minus Completed withdrawals, 2 decimals), `pendingCount` and `lastTransactionDate`, plus `asOf` (the end of the Singapore day of the newest Successful or PartiallySuccessful file). Accounts with no transactions are left out. No audit entry: only totals leave this service |
| POST | `/api/transactions/signals` | Service token only (scoring Lambda) | Body `{ "windowDays": 30, "clients": [{ "clientId": "...", "accountIds": [...] }] }`: `windowDays` 1 to 365, up to 100 clients, up to 100 accounts each. Per client, pooled over the accounts sent with it (a row counts only when its client and account both match): `lastTransactionDate`, `recentCount`, `previousCount`, `recentNetFlow`, `previousNetFlow` and `recentFailedCount`. "Recent" is the last `windowDays`, "previous" the `windowDays` before that. Net flow is Completed deposits minus Completed withdrawals, as a decimal string. Aggregates only: raw transactions are never returned. No audit entry |
| POST | `/api/transactions/ingest` | Admin | Manually re-trigger ingestion (recovery). Puts the same message the daily schedule sends on the ingestion queue, with `triggeredBy: "Admin"` and the Admin's user ID as `requestedBy`, and answers `202 { "status": "queued", "requestId": "..." }`. The Lambda does the work exactly as for a scheduled run: files already ingested are skipped, failed ones are retried, and the batch is recorded as `Admin`. Needs `INGESTION_QUEUE_URL`. The request is audited |

### Who may call what

Three routes accept service tokens:

- `GET /api/clients/{clientId}/transactions` is read by the interaction-service client snapshot. A service caller skips the
  assigned-Agent check, because the caller has already made it.
- `POST /api/transactions/account-summaries` is for service tokens only (client-service). User tokens get 403.
- `POST /api/transactions/signals` is for the scoring service token only. User tokens, Agents and Admins get 403.

Admins may read any client's transactions on the client transactions list, the client summary, the account transactions
list and the single-transaction route, with no assigned-Agent check. Their reads are audited under their own user ID. An
Admin asking for a client that does not exist gets an empty page (an Agent gets 403).

## Audit log

Every entry goes to `transactions.audit_log`, in the same database transaction as the change or read, so nothing is
returned or saved without its entry. The service can only insert and read audit rows. Entries are never changed.

**Written by the ingestion Lambda**

| What happened | Entry |
|---|---|
| A file's batch is saved (including a Failed batch for an unsupported file, or for a system failure such as SFTP, S3 or the account lookup. If the database itself is down nothing can be saved, so the message is retried) | `Create`, `entityId` = the batch ID, agent `system:ingestion` (or the Admin's user ID for a manual run). `afterValue`: `sourceFile`, `status` (Successful, PartiallySuccessful, Failed), `recordsProcessed`, `recordsAccepted`, `recordsRejected`, `startTime`, `endTime`, `errorMessage` (safe text only, never a raw exception), `rejections` (the first 50: `row`, `transactionId`, `accountId`, `reasons`) and `rejectionsTruncated`. The full list stays in `ingestion_batch.rejection_details` |

**Written by this service**

| What happened | Entry |
|---|---|
| An Admin asks for an ingestion run (`POST /api/transactions/ingest`) | `Create`, `entityId` = the request ID, `afterValue` `{ action: "IngestionRequested", triggeredBy: "Admin" }` |
| A read of client data (below) | `Read`, `entityId` as in the table, `agentId` = the user, or the service's client ID for a service caller |

| Read | `entityId` | `afterValue.resource` |
|---|---|---|
| All transactions | `transactions:list` | none |
| Ingestion batch history | `ingestion-batches:list` | none |
| One ingestion batch | the batch ID | `ingestion-batch` |
| A client's transactions | the client ID | `client-transactions` |
| A client's transaction summary | the client ID | `client-transactions-summary` |
| An account's transactions | the account ID | `account-transactions` |
| One transaction | the transaction ID | `transaction` |
| Viewing this audit trail | `audit_log`, or the entity filter | `audit_log`, written by the shared handler |

The `resource` tag exists because the IDs are all plain UUIDs: it tells the Audit page what kind of read it was.

**Not audited:** refused or failed requests (401, 403, 400 and errors), `account-summaries` and `signals` (only aggregates leave this service),
service-token reads of a client's transactions (the calling service audits the person),
the run status (the run was audited when requested, and the window only checks it every few seconds; the 15-minute limit, Admin-only batches and 100-row cap stop it being used to read the history unaudited),
and the currency lookups to client-service. The service never edits or deletes a transaction, so there are no `Update` or `Delete` entries.

List responses are `{ items, page, pageSize, totalItems }`. `pageSize` defaults to 20 (max 100).
`from` and `to` take a UTC date or timestamp; a date alone covers the whole day.

## When deployed (the `crm-transaction-service` stack)

The ECS task needs these:

- `INGESTION_QUEUE_URL` from `!ImportValue crm-ingestion-QueueUrl`, and `sqs:SendMessage` on `crm-ingestion-QueueArn` for the
  task role. Without them, "Run ingestion now" (`POST /api/transactions/ingest`) answers a clean 503.
- `CLIENT_SERVICE_URL`, for the currency lookup on the Admin transaction list and for the client access check. Without it the
  list still loads, with `currency: null`, and Agents are refused on the per-client routes (the check fails closed). Admins
  are not affected: their access check needs no call to client-service.
- The service-client credentials (`SERVICE_CLIENT_SECRET_ARN`, `COGNITO_TOKEN_URL`) for those service-to-service calls.

## Layout

| Path | What |
|---|---|
| `src/app.js` | Express app. `createApp()` wires shared middleware in the required order. Register routes here. |
| `src/server.js` | Entry point: settings, startup table check, listen, graceful shutdown on SIGTERM |
| `src/settings.js` | Service settings; requires `DB_SCHEMA=transactions`, and SSL with a CA bundle in production |
| `src/routes/` | One file per feature: the handlers for its endpoints (`ingestion-batches.js`, `transactions.js`, `account-summaries.js`, `signals.js`, `ingestion-trigger.js`). The audit-logs route is the shared `listAuditLogs()` handler, registered in `app.js` |
| `src/lib/ingestion-queue.js` | Sends the "ingest now" message to the ingestion queue (SQS), with one safe error if it cannot |
| `src/lib/account-currency.js` | Asks client-service for the currency of a page's accounts, for the Admin list; never throws |
| `src/lib/client-access.js` | Decides whether a user may see a client's data: an Admin, or the Agent the client is assigned to (asked of client-service, failing closed) |
| `src/lib/summary.js` | The Singapore-day window and the exact money sums for the client summary |
| `src/lib/account-summary.js` | Checks the account-summaries body, shapes a result row, and works out `asOf` from a file day |
| `src/lib/pagination.js` | Validates a list request's `page`, `pageSize`, filters and `from`/`to` |
| `src/lib/mappers.js` | Turns database rows into the API's JSON (camelCase, ISO UTC dates) |
| `tests/*.test.js` | Unit and route tests with a fake database. No Docker, database or AWS needed. |
| `tests/integration/` | Integration test against a throwaway local PostgreSQL in Docker (see Testing) |
| `migrations/` | `001_create_ingestion_batch.sql`, `002_create_transaction.sql`, `003_create_account_summary_index.sql` (applied by hand as `transactions_svc`) |
| `lambdas/ingestion/` | The ingestion Lambda (own package, own README) |
| `LOCAL-SETUP.md` | How to run the databases, queue, worker, services and mock bank files locally, to see the transaction data |
| `Dockerfile` | Build from the **repo root**: `docker build -f transaction-service/Dockerfile -t transaction-service .` |

## Run locally

From the repo root, once:

```bash
npm install
cp transaction-service/.env.example transaction-service/.env
```

Then, still from the repo root:

```bash
npm test --workspace transaction-service
npm run dev --workspace transaction-service     # loads .env and restarts when you save a file
```

Local Postgres needs the three migrations applied to a `transactions` schema, as the
`transactions_svc` user (not the admin), or the startup check fails. The ingestion Lambda's own local database
does this for you (`npm run db:up --workspace @crm/ingestion`).

To call the Admin endpoints you need an Admin access token (the service verifies real Cognito
tokens). Without a token every route except `/health` returns 401. Your `.env` is never committed.

**Trying "Run ingestion now" locally** needs a fake queue and the local worker: see the commented block in
`.env.example` and "Trying the Admin Run ingestion now button locally" in `lambdas/ingestion/README.md`.
To set up everything you need to see the transaction data locally (databases, queue, worker, the other services and the mock
bank files), follow [LOCAL-SETUP.md](LOCAL-SETUP.md).

## Testing

From the repo root. Neither command touches AWS or costs anything.

**Unit and route tests** (no Docker, under a second):

```bash
npm test --workspace transaction-service
```

**Integration test** against a real PostgreSQL, with the real migrations and the real app:

```bash
npm run test:integration --workspace transaction-service
```

It needs Docker running. It starts its own throwaway PostgreSQL 16 container (random port on
`127.0.0.1`, data in memory, never port 5432, no connection to any database you already run) and
removes it afterwards. The first run downloads the `postgres:16-alpine` image. If a run is killed,
clean up leftovers with `npm run db:clean-test --workspace @crm/ingestion`.

| File | What it checks |
|---|---|
| `tests/pagination.test.js` | Query-string checks: defaults, limits, filters, dates |
| `tests/ingestion-batches.test.js` | The batch-history handlers (list, detail and the run status) against a fake database |
| `tests/transactions.test.js` | The all-transactions, single-transaction, client-transactions and account-transactions handlers: shape, order, filters as parameters, access, audit |
| `tests/summary.test.js` | The client summary: the Singapore-day window, exact money sums, access and audit |
| `tests/client-access.test.js` | The "may this user see this client" check, with a fake client-service |
| `tests/account-currency.test.js` | The currency lookup for the Admin list: grouping by 100, and never throwing |
| `tests/account-summaries.test.js` | `POST /api/transactions/account-summaries`: body checks, service-token-only access, the totals |
| `tests/signals.test.js` | `POST /api/transactions/signals`: body checks, scoring-token-only access, the pooled counts and that nothing is audited |
| `tests/ingestion-trigger.test.js` | `POST /api/transactions/ingest`: Admin only, the queued message, the audit entry, a clean 503 without a queue |
| `tests/audit-logs.test.js` | `GET /api/admin/transactions/audit-logs`: Admin only, the response shape, the view is audited, bad filters are rejected |
| `tests/app.test.js` | Access rules over HTTP: 401, 403, 404, Admin allowed |
| `tests/integration/ingestion-batches.integration.test.js` | The real SQL: order, paging, filters, details, injection attempts, the audit entries for reads, and the run status |
| `tests/integration/account-summaries.integration.test.js` | The account totals against a real database, and the summary index from migration 003 |
| `tests/integration/signals.integration.test.js` | The signals query against a real database, and that it leaves no audit entry |

## Adding a route

1. Put the handlers in a new file under `src/routes/` and register them in `src/app.js` before `notFoundHandler()`.
2. Validate the query string with `parseListQuery()` and shape rows in `src/lib/mappers.js`. Pass values to SQL as parameters, never inside the SQL text.
3. Wrap the handler in `asyncHandler()`, use `requireRole(...)`, and write an audit row with `writeAudit(tx, ...)` for reads of client data. When the target ID alone does not say what was read
   (client, account, transaction and batch IDs are all UUIDs), add `afterValue: { resource: '<kind>' }` and a line to the Audit log table.
4. If another service calls it with a service token, add `{ method, path }` to `serviceRoutes` in `createApp()`.
5. Add unit tests, a case in `tests/app.test.js` for the access rules, and a line to the Routes table.
