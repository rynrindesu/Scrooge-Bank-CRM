# @crm/shared

Shared code for every Scrooge Global Bank CRM service and Lambda. It implements the `STD-*` rules from the Engineering Standards once, so services don't each write their own.

| Module | Use it for | Standard |
|---|---|---|
| `config` | Env vars and Secrets Manager secrets | STD-CFG |
| `logging` | JSON logs with redaction | STD-LOG |
| `tracing` | `X-Request-Id` handling | STD-TRACE |
| `errors` | `AppError`, standard error responses | STD-ERR |
| `db` | Postgres pool, `withTransaction()` | STD-DB |
| `audit` | Transactional audit writes and authorized audit-log reads | STD-AUDIT |
| `cors` | CORS + preflight | STD-CORS |
| `auth` | Cognito token checks, roles, service tokens | STD-AUTH |
| `health` | `GET /health` | STD-HEALTH |
| `idempotency` | `Idempotency-Key` handling | STD-IDEM |
| `http-client` | Service-to-service calls | STD-S2S |
| `countries` | The standard country list for nationality and country fields | |
| `server` | `createServer(app)`: the HTTP or HTTPS server a service listens on | |

## Install

The repo root `package.json` lists `shared` as an npm workspace. Run `npm install` at the repo root, then add `"@crm/shared": "*"` to your service's or Lambda's `package.json` dependencies.

## Using it in a service (Express)

**Order matters.** CORS must come before auth, or browser preflight requests fail.

```js
const express = require('express');
const {
  cors, requestId, health, authenticate, requireRole, idempotency,
  errorHandler, notFoundHandler, asyncHandler, AppError,
  withTransaction, writeAudit, isUniqueViolation, logger, getConfig, createServer,
} = require('@crm/shared');

const app = express();
app.use(cors());                 // 1. answer preflight without a token
app.use(requestId());            // 2. request ID for logs and outbound calls
app.get('/health', health());    // 3. public health check
app.use(express.json());
app.use(authenticate({           // 4. every other route needs a valid token
  serviceRoutes: [{ method: 'POST', path: '/api/clients' }],  // routes that accept service tokens
}));

app.post('/api/clients', idempotency(), asyncHandler(async (req, res) => {
  try {
    const client = await withTransaction(async (tx) => {
      const { rows } = await tx.query(
        'INSERT INTO client (email) VALUES ($1) RETURNING client_id, email', [req.body.email]);
      await writeAudit(tx, {
        crudAction: 'Create',
        entityId: rows[0].client_id,
        afterValue: rows[0],
        agentId: req.user ? req.user.userId : req.caller.clientId,
      });
      return rows[0];
    });
    res.status(201).json(client);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError('DUPLICATE', 'A client with this email already exists');
    throw err;
  }
}));

app.post('/api/users', requireRole('Admin'), asyncHandler(async (req, res) => { /* ... */ }));

app.use(notFoundHandler());      // after all routes
app.use(errorHandler());         // last

// createServer serves HTTPS when LISTEN_PROTOCOL=HTTPS (the ALB target groups in AWS), else HTTP.
createServer(app).listen(getConfig().port, () => logger.info('Service started'));
```

### Who the caller is

`authenticate()` sets, **from the token only** (never trust IDs in the body):

- `req.user = { userId, role, isRootAdmin, username }` for agents and admins
- `req.user = null` and `req.caller = { type: 'service', clientId }` for service tokens

Conventions:
- A user's `userId` **is** their Cognito `sub`. user-service must store the Cognito `sub` as `user_id` when it creates users.
- Roles come from Cognito groups: `Agent`, `Admin`, and `RootAdmin` (treated as Admin, with `isRootAdmin: true`).

### Checking users are still Active (STD-AUTH-06)

A disabled user's token stays valid until it expires, so `authenticate()` also checks their status (cached for 30 s):

- **user-service:** pass its own database check:
  `authenticate({ checkActive: async (userId) => (await query('SELECT status FROM "user" WHERE user_id = $1', [userId])).rows[0]?.status === 'Active' })`
- **Every other service:** set `USER_SERVICE_URL`. The default check calls user-service's `GET /api/users/{userId}` with a service token, so **user-service must list that route in its `serviceRoutes`**.
- **Local development only:** `AUTH_SKIP_ACTIVE_CHECK=true` skips the check. It refuses to start in ECS or Lambda.

## Using it in a Lambda

Lambdas use the same `config`, `logging`, `db` and `audit` code, without the Express middleware:

```js
const { runWithContext, withTransaction, writeAudit, logger } = require('@crm/shared');

exports.handler = async (event, context) => {
  for (const record of event.Records) {
    const message = JSON.parse(record.body);
    await runWithContext({ requestId: message.requestId || context.awsRequestId }, async () => {
      logger.info('Ingestion started', { triggeredBy: message.triggeredBy });
      await withTransaction(async (tx) => {
        // ... insert rows ...
        await writeAudit(tx, { crudAction: 'Create', entityId: batchId, agentId: message.requestedBy || 'system:ingestion' });
      });
    });
  }
};
```

Set `DB_POOL_MAX=1` for Lambdas.

## Errors

Throw an `AppError` anywhere; `errorHandler()` turns it into the standard response:

```js
throw new AppError('VALIDATION_FAILED', 'Some fields are invalid', [{ field: 'email', issue: 'invalid format' }]);
throw new AppError('INVALID_STATE', 'Cannot close an account with a non-zero balance');
```

Codes: `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `DUPLICATE`, `INVALID_STATE`, `IDEMPOTENCY_CONFLICT`, `DEPENDENCY_UNAVAILABLE`, `INTERNAL_ERROR`. Any other error becomes `INTERNAL_ERROR` and its details are only logged.

With Express 4, wrap async handlers in `asyncHandler()` so errors reach the error handler.

## Audit logging

- Always pass the transaction from `withTransaction()`, so the entry commits or rolls back with the change.
- For a read with no transaction, pass the pool: `writeAudit(await getPool(), { crudAction: 'Read', ... })`.
- `auditChanges(tx, { entityId, agentId, before, after, fields })` writes one `Update` entry per changed field.
- Passwords, secrets and tokens are refused.

### Reading audit logs

`listAuditLogs()` is exported from `@crm/shared` and `@crm/shared/audit`, already wrapped in `asyncHandler`.

```js
// After authenticate(), before /api/users/:userId.
app.get('/api/users/audit-logs', requireRole('Admin'), listAuditLogs());
```

- Admin and RootAdmin see the same service records. Agents and service tokens get 403; missing tokens get 401.
- Always include `requireRole('Admin')`. Do not add the endpoint to `serviceRoutes`.
- Uses `getPool()` and the service's `DB_SCHEMA`. No cross-schema reads or request-supplied table names.

All query parameters are optional. Invalid or unknown parameters return `400 VALIDATION_FAILED` with field details.

| Parameter | Rules |
|---|---|
| `entityId`, `agentId` | Exact strings, max 255 characters; system/service IDs allowed. |
| `crudAction` | `Create`, `Read`, `Update`, `Delete`. |
| `attributeName` | Exact string. |
| `from`, `to` | Inclusive ISO UTC timestamps (`Z` or `+00:00`); `from` must not exceed `to`. |
| `includeAuditReads` | `true` or `false`; default `false`. |
| `includeListReads` | `true` or `false`; API default `true` for existing callers. The Audit page explicitly sends `false` by default. |
| `page` | Positive safe integer; default `1`. |
| `pageSize` | 1–100; default `20`. |

Filters use AND and parameterized SQL. List and count use the same WHERE clause. Results sort by `date_time DESC, log_id DESC`.

Returns `{ items, page, pageSize, totalItems }`. Each item has `logId`, `crudAction`, `entityId`, `attributeName`, `beforeValue`, `afterValue`, `agentId` and `dateTime` (ISO UTC with `Z`). Before/after values are returned as stored. `totalItems` counts all matches across pages; new records can shift page contents.

Each successful read, including zero results, writes one `Read` entry before responding:

- `agentId`: `req.user.userId`.
- `entityId`: the supplied entity filter, otherwise `audit_log`.
- `afterValue`: `{ resource: 'audit_log', filters, resultCount }`; validated filters and current-page count only.

400/401/403 responses create no entry. Read or audit-insert failures return no success response. Never log returned rows or update/delete audit records.

Rows with `entity_id = 'audit_log'` are hidden unless `includeAuditReads=true`. Entity-specific read entries remain visible. The current request's entry appears only in subsequent reads. The marker requires a text `entity_id`, as used by the existing schemas.

`includeListReads=false` hides known directory and collection reads in the current service schema, including account, transaction, task and goal lists identified by their stored metadata. Filtering happens before both pagination and counting. Mutations, individual-record views, unknown reads and malformed historical payloads remain visible. This filter is independent of `includeAuditReads` and never removes saved audit entries. User directory reads now store their actual Admin/Agent scope, status and pagination; historical entries without a role remain labelled as user-directory reads.

Only user-service is mounted in this ticket. The other services are follow-ups:

| Service | Path |
|---|---|
| user-service | `GET /api/users/audit-logs` |
| client-service | `GET /api/admin/clients/audit-logs` |
| transaction-service | `GET /api/admin/transactions/audit-logs` |
| scoring-service | `GET /api/scoring/audit-logs` |
| interaction-service | `GET /api/admin/interactions/audit-logs` |
| documents-service | `GET /api/onboarding/audit-logs` |

## Calling another service

```js
const { callService } = require('@crm/shared');
const { data } = await callService(`${process.env.CLIENT_SERVICE_URL}/api/clients`, {
  method: 'POST', body: payload, idempotencyKey: jobKey,
});
```

Upstream errors are passed through (e.g. `DUPLICATE`), and an unreachable service becomes `DEPENDENCY_UNAVAILABLE`.

## Idempotency table

Services using `idempotency()` need this migration in their own schema:

```sql
CREATE TABLE idempotency_key (
  key_value       text PRIMARY KEY,
  request_hash    text NOT NULL,
  status          text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
```

## Environment variables

| Variable | Used by | Example |
|---|---|---|
| `SERVICE_NAME` | logging | `client-service` |
| `PORT` | config | `3000` |
| `LISTEN_PROTOCOL` | server | `HTTP` (default) or `HTTPS`. In AWS it comes from `crm-compute-TargetProtocol` |
| `AWS_REGION` | config | `ap-southeast-1` |
| `LOG_LEVEL` | logging | `info` |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | db | |
| `DB_SCHEMA` | db, audit, idempotency | `clients` |
| `DB_SECRET_ARN` | db | Secrets Manager ARN, or `local:DB_SECRET_JSON` |
| `DB_SSL`, `DB_SSL_CA` | db | `true`, path to the RDS CA bundle |
| `DB_POOL_MAX` | db | `10` (`1` for Lambdas) |
| `COGNITO_USER_POOL_ID` | auth | |
| `COGNITO_CLIENT_ID` | auth | Frontend app client ID(s), comma-separated |
| `COGNITO_SERVICE_CLIENT_IDS` | auth | Service app client IDs, comma-separated |
| `CORS_ALLOWED_ORIGINS` | cors | `https://app.<yourdomain>,http://localhost:5173` |
| `USER_SERVICE_URL` | auth | `https://api.<yourdomain>` |
| `COGNITO_TOKEN_URL` | http-client | `https://<domain>.auth.ap-southeast-1.amazoncognito.com/oauth2/token` |
| `COGNITO_SERVICE_SCOPE` | http-client | `crm/internal` |
| `SERVICE_CLIENT_SECRET_ARN` | http-client | Secret with `{ "clientId", "clientSecret" }` |
| `AUTH_SKIP_ACTIVE_CHECK` | auth | `true` **locally only** |

### Secrets locally

Every `*_SECRET_ARN` can be `local:<ENV_VAR>`. The secret's JSON then comes from that env var, so code is identical locally and in AWS:

```
DB_SECRET_ARN=local:DB_SECRET_JSON
DB_SECRET_JSON={"username":"clients_svc","password":"localdev"}
```

Only use this in local `.env` files, which are never committed.

## Countries

`countries/countries.json` is the one country list (ISO 3166-1, plus Kosovo) for `nationality`, `countryOfBirth` and the address `country`. The database stores the list's `name`. `toCountryName()` accepts any spelling on the list (name, ISO alpha-2 or alpha-3 code, alias or nationality word), ignoring case, accents and punctuation, and returns that name, or `null` when the value is not a country:

```js
const { toCountryName } = require('@crm/shared');
toCountryName('sgp');          // 'Singapore'
toCountryName('Singaporean');  // 'Singapore'
toCountryName('D');            // 'Germany' (passport MRZ code)
toCountryName('Utopia');       // null
```

The frontend imports the same JSON, so the form and the API accept the same spellings. Add a spelling to a country's `aliases` rather than writing a mapping elsewhere.

## Tests

```
npm test --workspace @crm/shared
```

Audit integration tests use a temporary local PostgreSQL cluster:

```sh
npm run test:integration:audit --workspace=@crm/shared
```

Requires PostgreSQL 16+ `initdb` and `pg_ctl` on PATH, or their directory in `PG_BIN`, matching the configured production database. Alternatively, with the `postgres:16` Docker image already available:

```sh
AUDIT_TEST_DOCKER=1 npm run test:integration:audit --workspace=@crm/shared
```

Fixtures are rolled back and the temporary cluster/container is removed afterward. Existing databases are untouched. These checks cover list filtering, counts, pagination and preservation of mutations and uncertain reads across all six service schemas.

Changes to this package affect every service, so add a test with every change and get a review before merging.
