# @crm/shared

Shared code for every Scrooge Global Bank CRM service and Lambda. It implements the `STD-*` rules from the Engineering Standards once, so services don't each write their own.

| Module | Use it for | Standard |
|---|---|---|
| `config` | Env vars and Secrets Manager secrets | STD-CFG |
| `logging` | JSON logs with redaction | STD-LOG |
| `tracing` | `X-Request-Id` handling | STD-TRACE |
| `errors` | `AppError`, standard error responses | STD-ERR |
| `db` | Postgres pool, `withTransaction()` | STD-DB |
| `audit` | `writeAudit()` inside the same transaction | STD-AUDIT |
| `cors` | CORS + preflight | STD-CORS |
| `auth` | Cognito token checks, roles, service tokens | STD-AUTH |
| `health` | `GET /health` | STD-HEALTH |
| `idempotency` | `Idempotency-Key` handling | STD-IDEM |
| `http-client` | Service-to-service calls | STD-S2S |

## Install

The repo root `package.json` lists `shared` as an npm workspace. Run `npm install` at the repo root, then add `"@crm/shared": "*"` to your service's or Lambda's `package.json` dependencies.

## Using it in a service (Express)

**Order matters.** CORS must come before auth, or browser preflight requests fail.

```js
const express = require('express');
const {
  cors, requestId, health, authenticate, requireRole, idempotency,
  errorHandler, notFoundHandler, asyncHandler, AppError,
  withTransaction, writeAudit, isUniqueViolation, logger, getConfig,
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

app.listen(getConfig().port, () => logger.info('Service started'));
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

## Tests

```
npm test --workspace @crm/shared
```

Changes to this package affect every service, so add a test with every change and get a review before merging.
