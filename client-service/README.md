# Client Service

Implemented: `GET /api/clients` (IDT-64), `GET /api/clients/:clientId` (IDT-60), manual `POST /api/clients` (IDT-58), account creation/listing under `/api/clients/:clientId/accounts`, and public `GET /health`. Client endpoints require an active, signed-in Agent, with these exceptions: Admins may read a client's profile and accounts, and an internal service (a service token) may read a client's profile or create a client from an onboarding job (Path 2), see "Service callers" below. Everywhere else, Admin and service callers are rejected.

Manual creation requires an identity document and saves the client, its document reference,
Create audits and retry result together. AI-assisted onboarding (Path 2) reaches the same
`createClientRecord()` through the same `POST /api/clients`, called by Documents Service
with a service token when an Agent confirms an onboarding job (see below).
Agents can separately open CRM account records for their active, verified clients.
Client creation and verification do not automatically open an account. Funding and
external core-banking provisioning are not implemented.

## Database ownership

Client Service owns five tables in the `clients` schema:

| Table | Purpose |
| --- | --- |
| `client` | Client profiles, current Agent assignment and onboarding job reference |
| `client_document` | Document metadata and references to files stored in S3 |
| `account` | CRM banking account records linked to a client |
| `command_result` | Saved submission results for safe retries |
| `audit_log` | Records of client-related actions |

Migration `001_clients.sql` creates the client, document metadata, retry-result
and account tables, together with their retention triggers. Migration
`002_client_deactivation.sql` adds `client.deactivation_reason` (1–500 characters),
required whenever `status = 'Deactivated'`. Apply migrations in number order as
`clients_svc`, each in a transaction. Migration `003_account_deposit_and_closure.sql`
adds `account.initial_deposit` (`numeric(15,2)`, 0.00 or more, required; existing
accounts get 0.00) and `account.closure_reason` (1–500 characters, required when
`status = 'Closed'`). Migration `004_autofill_document.sql` adds
`client_document.extracted_fields` (JSON object) and `confidence_score` (0–100), set
only when `source = 'AutofillExtraction'`.
Shared schema setup creates the audit table.

## Path 2: creation from an onboarding job (Feature 6 confirm)

`POST /api/clients` is the only route listed in `serviceRoutes`. A service token
goes to the JSON Path 2 handler; a user token goes to the multipart Path 1 handler
(Agents only), so an Agent can never send a Path 2 body. Documents Service sends:

```json
{
  "onboardingJobId": "<uuid>",
  "agentId": "<uuid of the Agent who reviewed and confirmed the job>",
  "objectKey": "onboarding/<onboardingJobId>/document",
  "extractedFields": { "fullName": { "value": "...", "confidence": 99.1 } },
  "confidenceScore": 97.25,
  "client": { "fullName": "...", "identityType": "NRIC", "...": "every Path 1 field", "reviewed": true }
}
```

with an `Idempotency-Key` derived from the job, so a retried confirm returns the
first result instead of creating a second client. `client` runs through
`validateClientInput()`, the same rules as Path 1; error details keep plain field
names so the review form can highlight them. The client is created Verified,
assigned to that Agent, with `onboarding_job_id` set (unique, so one job makes at
most one client). No file is uploaded: the object is already in the documents
bucket, and a HEAD request checks it exists and supplies its version, size and
type. The `client_document` row is `AutofillExtraction` with the extracted fields
and confidence. The client's Create audit records `source`, `onboardingJobId` and
the idempotency key. A duplicate email or phone returns `DUPLICATE` and rolls
everything back, including the retry claim, so the Agent can correct and retry.

The `agentId` comes from the body because a service token carries no user. Only
service tokens reach this handler, and Documents Service takes it from the
Agent's own validated token. The team currently shares one Cognito service
client, so this route cannot tell Documents Service apart from other services.

In AWS the task role also needs `s3:GetObject` (which HEAD uses) on
`crm-client-documents-<acct>/onboarding/*`, and `kms:Decrypt` on the
`crm-extraction` documents key.

The document table stores a bucket, object key and optional version ID, not the
file itself. Inserting a row does not upload a file to S3. A required `client_id`
references an existing client; client and document rows can be inserted in the
same database transaction. A database rollback does not undo an S3 upload, so
the confirmation workflow must handle that failure separately.

`uploaded_by` records the historical uploader. Future document endpoints must
check the client's current `assigned_agent_id` for Agent access. The trusted
uploader identity for `ClientSubmission` remains part of the pending contract.
The `clients_svc` role owns the tables created by the migration. Retention triggers
reject DELETE and TRUNCATE on client, document and account rows with SQLSTATE `P1001`.
As table owner, this role can disable those triggers. The administrator-owned
audit table grants the service only INSERT and SELECT access. Document
viewing endpoints are not implemented. Manual creation is now connected to the
frontend; existing client GET responses are unchanged.

## Code flow

- `src/server.js`: checks configuration/database availability, opens the HTTP listener and closes connections on shutdown.
- `src/app.js`: wires global middleware, authentication, the client router and error handlers, with injectable database, authentication and storage dependencies for tests.
- `src/clients/routes.js`: maps client and account endpoints to controllers and attaches the Agent role check and upload middleware.
- `src/clients/controller.js`: reads HTTP inputs, validates requests, calls service operations and sends responses. Account requests keep query, content-type and client-ID validation before the submission-key check.
- `src/clients/service.js`: implements client reads, manual creation and account operations. User list and profile reads hold row share locks while their Read audits commit; audit/commit failure prevents returning client data. Internal service-token profile and account reads, and the service-only active-accounts read, create no audit entry. Account creation checks assignment and verification under a row lock, then commits the account, audit and retry result together. Account listing by an Agent or Admin is also audited.
- `src/clients/validation.js`: validates and normalizes client and account fields.
- `src/validation/params.js`: validates client IDs and pagination, and provides the common field-validation error helper.
- `src/middleware/idempotency.js`: validates submission UUIDs from the `Idempotency-Key` header. Client creation uses its middleware before processing the upload; account creation uses its helper after checking the request format and client ID.
- `src/middleware/upload.js`: configures multipart parsing, size limits and upload errors.
- `src/documents/service.js`: checks document signatures, measures file size, computes SHA-256 and inserts document metadata with its Create audit using the client creation transaction.
- `src/documents/storage.js`: conditionally uploads to S3 and verifies the existing object on a retry. It never deletes files after a failed/uncertain database commit.

The client service exports `createClientRecord(tx, options)` to insert a client,
handle duplicate email/phone conflicts and write a Create audit containing only
`{ source }`. Callers supply validated input and trusted actor, assignment and
source values. `createManual` manages the transaction and retry key, calls this
helper with `source: 'ManualUpload'`, uploads and records the required document,
then saves the retry result. Future automated onboarding can reuse the helper;
its endpoint and additional audit metadata remain to be implemented.

Assignment uses `assigned_agent_id`; `created_by` is historical. A missing or inaccessible profile returns the same 404. Profile responses include identity and income fields; the list only includes summary fields. Responses use `Cache-Control: no-store`.

User-status checks use the shared authentication middleware's default 30-second cache, matching the other downstream services. This reduces repeated calls to user-service. Disabling an account or revoking a session can take up to 30 seconds to affect a cached authorization result. This is separate from caching client data; responses continue to use `Cache-Control: no-store`.

## Local configuration

From the repository root, run `npm install` to register the workspace. Copy `client-service/.env.example` to `client-service/.env` and replace placeholders locally.

For a fresh database, provision the shared schemas using
`infrastructure/sql/setup-schemas.sql` with the infrastructure administrator connection.
Then connect as `clients_svc` and apply `client-service/migrations/001_clients.sql`
once inside a transaction (for example, using `psql -X -v ON_ERROR_STOP=1
--single-transaction -f client-service/migrations/001_clients.sql`).

The consolidated initial migration has not been applied to Aurora as of 14 October
2026. For a local database with the previous client migrations, reset only the
client-service tables (`account`, `client_document`, `command_result`, `client`)
and their functions with the local administrator, preserving `clients.audit_log`
and all other service data. Take a backup first. Ensure
`clients_svc` has USAGE and CREATE on the clients schema, then apply `001` as
`clients_svc`. Do not run `docker compose down -v`, which also removes local
user-service data. Do not rerun the full shared setup against an existing database.

Migrations are not run automatically at application startup. Applying migrations
locally does not apply them to Aurora. Both migrations and the runtime use
`clients_svc`. The current users-only Compose setup does not automatically create
the client tables or set the `clients_svc` password.

| Setting | Meaning |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | The database this process will actually use. Local data does not sync to Aurora. |
| `DB_SCHEMA=clients` | Selects the Client Service schema, including its audit table. |
| `DB_SECRET_ARN=local:DB_SECRET_JSON` | Reads the database login from the local environment value. |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` | Existing pool and frontend client used to verify the Agent's access token. |
| `USER_SERVICE_URL` | Address used to check whether the Agent is still active. |
| `TRANSACTION_SERVICE_URL` | transaction-service address for account balances and the close-account check (`POST /api/transactions/account-summaries`, service token). |
| `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE` | Where the backend obtains its own service token; scope is `crm/internal`. |
| `SERVICE_CLIENT_SECRET_ARN` | Credentials for that backend service token, separate from the Agent's login. |
| `COGNITO_SERVICE_CLIENT_IDS` | Identifies machine callers so they cannot be mistaken for human Agents. |
| `CORS_ALLOWED_ORIGINS` | Browser frontend origins allowed to read responses. |
| `CLIENT_DOCUMENTS_BUCKET` | Required upload bucket: the Compose-created bucket locally, or the existing private bucket in AWS. |
| `S3_ENDPOINT` | Local MinIO endpoint; leave unset for AWS S3. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Dummy MinIO credentials locally; use the AWS profile/task role for AWS. |

The default authentication checks User Service on every protected request. User Service must accept the configured machine client and internal scope on its user-status endpoint. Do not disable this check to hide a configuration error.

After configuration, from the repository root:

```sh
npm run dev --workspace client-service
```

The local `.env.example` sets `PORT=3002` and `HOST=127.0.0.1`. When `PORT` is
unset, the server defaults to port 3000. For a container, configure:

```env
PORT=3000
HOST=0.0.0.0
```

For Aurora, use the writer endpoint, actual Secrets Manager ARNs, `DB_SSL=true`,
and `DB_SSL_CA` pointing to the trusted RDS CA bundle. The ECS task role needs
permission to read the specified secrets (and decrypt them when required).
Database network access and the PostgreSQL login are separate from those AWS
permissions. No infrastructure has been deployed by this change.

## Requests

- `GET /api/clients?page=1&pageSize=20` returns
`{ items, page, pageSize, totalItems }`. Page starts at 1 and defaults to 1;
pageSize defaults to 20 and accepts 1–100. Only active clients assigned to the
signed-in Agent appear in the list and totalItems. An out-of-range page returns
an empty items array with the same totalItems.
Each successful list request, including an empty page, commits one Read audit
with entity ID `clients:list`, the authenticated Agent ID, and only `{ page, pageSize }`
in after_value. Names, emails and phone numbers are not copied into the audit.
Audit or transaction failure returns an error instead of client data.
Only page and pageSize are accepted. Legacy limit/offset parameters, unknown
filters, duplicate query parameters and invalid numbers return 400.
Sorting is newest creation first, with client ID breaking ties. Pages can shift
if data is created, reassigned or deactivated between requests.

- `GET /api/clients/:clientId` returns the profile object after committing its
Read audit. A malformed UUID returns 400. Authentication failures return 401;
disallowed roles return 403. Both routes accept a Cognito access token in the
`Authorization: Bearer ...` header.

### Manual creation

`POST /api/clients` accepts `multipart/form-data` with exactly one text field
`payload` (JSON client details) and exactly one required file field `document`. It requires an
`Idempotency-Key` UUID header as well as the Agent access token. The browser
must let FormData set the multipart Content-Type/boundary.

The payload uses the camelCase profile fields: `fullName`, optional `firstName`
and `lastName`, `identityType`, `identityNumber`, `dateOfBirth`, `gender`, optional
`countryOfBirth` and `nationality`, `email`, `phoneNumber`, `address`, `city`,
`state`, `country`, `postalCode`, `employmentStatus`, optional `occupation` and
`employerName`, `sourceOfIncome`, `annualIncomeBracket`, optional `expiryDate`,
and `reviewed: true`. Nationality is required for every client; expiry is required for passports. NRICs have no expiry date, so none is stored for them.
Employment checks remain unchanged:
occupation and employer are required for employed/self-employed clients.
Age is 18–100, using UTC calendar dates; impossible dates and expired documents
are rejected. Phone numbers need an explicit +country code, except 8-digit Singapore
numbers (starting 3, 6, 8 or 9), which are stored with `+65`. `fullName`,
`firstName` and `lastName` are stored in capitals, as printed on NRICs and
passports, on creation (both paths) and on update. Blank optional
fields become NULL. The server rejects extra fields, including caller-supplied
ownership, verification status, S3 addresses and onboarding job IDs.

One JPEG, PNG or PDF, at most 5 MiB, must be attached. The server checks file signatures
and end markers rather than the filename/browser MIME, and calculates the size
and SHA-256. This is not malware scanning, full document parsing, or government
identity verification. NRIC/FIN and passport numbers receive format validation;
the Agent's explicit review confirms the manual submission. Successful creation
sets `Active` and `Verified`, with the signed-in Agent as creator, current assignee
and document uploader. The document source is `ManualUpload`. No bank account is created.

Success is HTTP 201 with `{ clientId, documentId, verificationStatus: "Verified" }`.
A submission without an identity document returns HTTP 400.
The same Agent/key/details/file returns the same result without another upload
or audit. A different payload/file under a completed key returns 409. A replay
after the client has been reassigned returns 404. Duplicate email/phone returns
409; validation returns 400; unconfirmed upload/database outcomes return 503.
Retry an uncertain response with the same key, details and file.

### Admin client list and profile view

`GET /api/admin/clients` is for Admins (Root Admin included); Agents and service tokens
get 403. It returns clients for every agent, including Deactivated ones, as
`{ items, page, pageSize, totalItems }` with the same item fields as the Agent list
(client fields only, no account data). `?page=` and `?pageSize=` use the same parsing
as the Agent list (defaults 1 and 20, at most 100); optional `?status=Active` or
`?status=Deactivated` filters both the items and `totalItems`. Other values and other
query parameters return 400. Both lists share one query function (an `agentId` filter
for Agents, none for Admins) and the same `clients:list` Read audit, which also records
the status filter when one is used. The full path is registered in Express.

Admins may also `GET /api/clients/:clientId` and `GET /api/clients/:clientId/accounts`
for any client, read-only (each audited as the Admin's read; a missing client is 404).
Edit, deactivate, account creation and close-account routes remain Agent-only.
Reactivation is Admin-only (see below).

### Client updates

`PUT /api/clients/:clientId` accepts JSON containing only the fields being changed.
Only the client's currently assigned Agent may call it; another Agent's client returns
404 and Admins get 403. Editable fields are the profile fields from creation except
`identityType`, `identityNumber` and `expiryDate`, which stay tied to the uploaded
document. Sending a read-only field (`clientId`, `assignedAgentId`, `status`,
`verificationStatus`, `deactivationReason`, identity fields, timestamps) returns 400
"This field cannot be changed."; unknown fields and an empty body also return 400.

Each submitted field uses the creation rules and normalization. Rules that depend
on other fields (postal code for the country, occupation/employer for employed
clients, nationality for passports) are checked against the stored client merged with
the changes. A deactivated client returns 409 `INVALID_STATE`; an email/phone clash
returns 409 `DUPLICATE` with the creation message.

The client row is locked, updated and audited in one transaction. Each changed field
writes one `Update` audit row with `attributeName` and before/after values. Personal
values are masked in audit rows (`fullName`, `firstName`, `lastName`, `address` keep
their first character, `email` its first character and domain, `phoneNumber` its last
four digits; `dateOfBirth` and `postalCode` are hidden). Employment and income
values are recorded as-is. A request that changes nothing returns 200 with the
client and writes no audit rows. Success returns 200 with the updated profile.

### Client deactivation

`PUT /api/clients/:clientId/deactivate` takes JSON `{ "reason": "..." }`. Only the
client's assigned Agent may call it (another Agent's client returns 404; Admins get 403).
The reason is trimmed and must be 1–500 characters; line breaks are allowed, other
control characters and extra fields are rejected with 400. An already deactivated
client returns 409 `INVALID_STATE`.

The client row is locked and set to `status = 'Deactivated'` with its
`deactivationReason`; nothing is deleted. Two `Update` audit rows (`status` and
`deactivationReason`, with before/after values) commit in the same transaction.
Success returns 200 with the updated profile. A deactivated client leaves the
Agent's `GET /api/clients` list, which only returns Active clients, but
`GET /api/clients/:clientId` still returns it (with `deactivationReason`). It can no
longer be updated or have accounts opened.

### Client reactivation

`PUT /api/clients/:clientId/reactivate` takes JSON `{ "reason": "...", "assignedAgentId": "..." }`.
Only Admins may call it; Agents and service tokens get 403. `reason` follows the
deactivation rules. `assignedAgentId` is optional. Without it, the client returns to its
previous agent. Other fields return 400. A missing client returns 404, and a client that
is already Active returns 409 `INVALID_STATE`.

The agent who will be assigned must be an Active Agent. client-service asks user-service
(`GET /api/users/:userId` with its service token) while holding the client's row lock. A
user who is missing, disabled, being disabled or not an Agent returns 400 on
`assignedAgentId`. When the previous agent is no longer active, the Admin must choose one.
If user-service cannot answer, the request returns 503 and the client stays Deactivated.

The client is set to `status = 'Active'`, `deactivationReason` is cleared and the agent is
assigned. Accounts are not changed: closed accounts stay Closed. Email and phone stay
unique across deactivated clients, so reactivation cannot cause a clash. `Update` audit
rows for `status`, `assignedAgentId` (only when it changes), `deactivationReason` (its old
value is kept as the before value) and `reactivationReason` (the Admin's reason; there is no
column for it) commit in the same transaction, under the Admin's user ID. Success returns
200 with the updated profile.

### Account creation and listing

`POST /api/clients/:clientId/accounts` accepts JSON and an `Idempotency-Key` UUID
header. Only the client's currently assigned, active Agent may call it.

```json
{ "type": "Savings", "currency": "SGD", "branchId": "BR-012", "initialDeposit": "1500.00" }
```

Types are `Savings`, `Checking`, and `Business`; currencies are `SGD`, `USD`, `EUR`,
and `GBP`, defaulting to `SGD` when omitted. Branch IDs are normalized to uppercase and must contain 1–32 letters,
digits or hyphens, beginning with a letter or digit. This validates their format;
there is no branch directory integration. `initialDeposit` is required: a decimal
string of 0.00 or more with up to 2 decimal places (JSON numbers are rejected), stored
as `numeric(15,2)` and returned with 2 decimal places. Extra fields (including
balances, account IDs, ownership or status) are rejected with 400.

The client must be `Active` and `Verified`; otherwise a new creation returns
409 `INVALID_STATE`. Missing and other-Agent clients both return 404. A row share
lock prevents changes to client verification, status or assignment during creation.
Success returns 201 with `{ accountId, clientId, type, currency, branchId, status,
openedAt, initialDeposit, closureReason }`. The account UUID, `Active` status, opening time and creator are set
by the backend. This creates a CRM account record; it does not provision an
external bank account, move funds or claim a balance.

The account, one Create audit and saved retry result commit together. The audit
contains only `{ entityType: "Account", clientId }`. Audit failure rolls back the
creation. Keys are scoped to Agent, client and route. Identical concurrent/repeated
requests return the same result; changed fields under the same key return 409
`IDEMPOTENCY_CONFLICT`. An uncertain result returns 503 and must be retried with
the original key and fields. Replays recheck current assignment and write a Read
audit, without inserting another account or Create audit. A replay may confirm
an already-created account even if the client's status or verification later changes.

`GET /api/clients/:clientId/accounts` returns `{ items }`, newest first, after
committing a Read audit. Agents need current assignment; Admins can read any client's accounts. It includes retained
accounts when a client's status or verification has changed. Query parameters are
not accepted on account endpoints. The service-token account lookup for
transaction ingestion is `POST /api/accounts/lookup`, see "Service callers".

Each listed account also has `balance` and `balanceAsOf`. Balances are never stored:
after the read commits, `src/accounts/balances.js` makes one call to transaction-service's
`POST /api/transactions/account-summaries` (at most 100 account IDs per call) and computes
`balance = initialDeposit + netFlow` in integer cents, returned as a 2-dp decimal string
in the account's own currency. An account missing from the summaries has no
transactions (net flow 0.00). `balanceAsOf` is the summaries' `asOf`, the end of the
latest ingested SGT day. If transaction-service is unavailable or answers malformed
data, the accounts are still returned with `balance: null` and `balanceAsOf: null`, and
a warning without personal data is logged. Balances are never added across accounts.

### Service callers

Five routes accept a service token (they are listed in `serviceRoutes` in `src/app.js`), and nothing else does:

| Route | Used by |
| --- | --- |
| `GET /api/clients/:clientId` | transaction-service's assignment check, and interaction-service's snapshot and case summary |
| `GET /api/clients/active-accounts` | the scoring Lambda, to page through Active clients and their Active account IDs; service tokens only, with no audit entry |
| `GET /api/clients/:clientId/accounts` | interaction-service's snapshot, to read a client's accounts; with no audit entry |
| `POST /api/clients` | documents-service, to create a client when an Agent confirms an onboarding job (Path 2, see above) |
| `POST /api/accounts/lookup` | the transaction-ingestion Lambda, to check that each CSV row's `clientId` owns its `accountId` |

`POST /api/accounts/lookup` takes `{ "accountIds": [...] }`: UUID strings, at most 100 different ones (repeats are looked up once). An empty list, more than 100, a value that is not a UUID or any other field is 400 `VALIDATION_FAILED`. It returns `{ "accounts": [{ "accountId", "clientId", "accountStatus", "currency" }] }` with every existing account, including `Closed` ones and accounts of deactivated clients. Unknown accounts are left out, and no match is `{ "accounts": [] }` with 200, not 404. User tokens get 403. It is a system check by the Lambda, not a user action, so it writes no audit row. The Lambda sends a file's accounts in groups of 100. Transaction-service also calls it to show each account's `currency` next to amounts in the Admin transaction list.

For the profile read, a service has no signed-in user and no assigned Agent, so it reads any client, like an Admin, and gets the same reply, which includes `assignedAgentId`. This internal read writes no audit entry; direct Agent and Admin profile reads remain audited under their user ID. Service tokens on routes not listed above, or on other methods of these paths, are rejected with 403 before any data is read. `COGNITO_SERVICE_CLIENT_IDS` must include the calling service's app client for its token to be recognised, so list only the services that need this.

### Account closure

`PUT /api/accounts/:accountId/close` takes JSON `{ "reason": "..." }` (same rules as
deactivation). Only the assigned Agent of the account's client may close it; another
Agent's account and a missing account both return 404, and Admins get 403. An already
closed account returns 409 `INVALID_STATE`.

Inside one transaction the client is share-locked, the account row is locked, and the
balance is checked with the same account-summaries call (3 s timeout, so the lock is
held briefly). A balance other than exactly `0.00` returns 409 "The account balance must
be zero before it can be closed."; pending transactions return 409 "The account has
pending transactions." If transaction-service is unreachable the request returns 503
`DEPENDENCY_UNAVAILABLE` and the account stays open: an account is never closed on an
unchecked balance. Otherwise the account is set to `Closed` with its `closureReason`
(nothing is deleted) and two `Update` audit rows are written, `accountStatus` and
`closureReason`, whose values are `{ entityType: "Account", clientId, value }` so they
record the client as account creation does. Success returns 200 with the updated
account, including its `balance` and `balanceAsOf`.

The profile's Accounts section lists persisted accounts and offers Open Account
for active, verified clients. Before sending, the browser saves the key and exact
account fields in tab session storage, scoped to Agent and client. An uncertain
submission stays available for retry after reload, with its fields locked. No
credentials, client personal fields or balances are saved there.

### S3 configuration and recovery

For local uploads, start the existing MinIO Compose service from the repository root:

```sh
npm run s3:up --workspace @crm/ingestion
```

This uses `transaction-service/lambdas/ingestion/local/docker-compose.s3.yml`.
Set these backend variables in `client-service/.env` (also in `.env.example`):

```dotenv
S3_ENDPOINT=http://127.0.0.1:9100
CLIENT_DOCUMENTS_BUCKET=crm-ingestion-raw-local
AWS_REGION=ap-southeast-1
AWS_ACCESS_KEY_ID=local-dev-minio
AWS_SECRET_ACCESS_KEY=local-dev-minio-secret
```

Compose creates that local bucket automatically. If `LOCAL_S3_PORT` is overridden,
use the same port in `S3_ENDPOINT`. The adapter uses path-style addresses for the
local endpoint. This shared development bucket is disposable: ingestion tests may
clear it, and stopping/removing its container loses uploaded files. Use specimen
documents locally. Unset the endpoint and dummy credentials when using AWS.

For AWS, set `CLIENT_DOCUMENTS_BUCKET` in the backend environment to the existing bucket
exported as `ClientDocumentsBucketName` by `infrastructure/extraction.yaml`.
Do not create another bucket for this feature. Only the backend communicates
with S3, so this upload flow needs no browser-to-S3 CORS configuration.

On your laptop, the AWS SDK uses your configured AWS credentials/profile. On ECS,
it uses the service task role. That backend identity needs `s3:PutObject` and
`s3:GetObject` for the bucket's `manual/*` objects, and `kms:GenerateDataKey` and
`kms:Decrypt` on the bucket's encryption key (subject to its key policy). The
GetObject permission is needed for HEAD when recovering an already uploaded
file. The bucket's default encryption is retained. This change does not configure
credentials, grant AWS permissions, deploy infrastructure or upload test files
to AWS. Without a bucket setting, creation fails with a storage-configuration error. Automated tests inject storage; there is no
production switch that silently pretends a file was uploaded.

Keys have the form `manual/<agent UUID>/<submission UUID>/<request hash>.<type>`;
they contain no names or identity numbers and do not trigger the extraction
stack's `onboarding/` notification. Conditional writes prevent this code from
overwriting an object. A retry verifies its stored hash, MIME and length before
reusing it. `object_version_id` is saved if S3 returns one. Upload time remains
NULL unless a retry obtains S3's LastModified timestamp.

The SQL transaction remains open during a bounded S3 call (12 seconds total);
lock waits are capped at 5 seconds and individual SQL statements at 20 seconds.
This serializes concurrent copies of the same submission and rolls back the
client, document and audit rows together on failure. An S3 upload cannot be
rolled back by PostgreSQL. No immediate file deletion is attempted, because the
database COMMIT may have succeeded even if its acknowledgement was lost.

Recovery is to retry the original submission. Abandoned uploads remain private
until an administrator reconciles them: pause manual creation and wait for
in-flight requests to finish, identify the affected submission's object keys,
check `clients.client_document` for references and `clients.command_result` for
completed submissions, then separately approve cleanup of confirmed unreferenced
objects (including versions if versioning is enabled). Do not apply a blanket
expiry rule to `manual/`; it also contains retained client documents. This release
does not include an automatic cleanup worker, and does not prune retry records.

## Tests

```sh
npm test --workspace client-service
```

The default run checks HTTP authentication, roles, client/file validation and S3
retry behaviour using simulated credentials/storage; it does not call Cognito or AWS.

The PostgreSQL tests additionally require a fresh disposable database named
`clients_api_test`, with shared setup and all migrations applied as `clients_svc`, accessible through
a private Unix socket at `/tmp/crm-client-api.<suffix>` on port 55440. Set
`CLIENT_TEST_SOCKET` to that directory when running the same command. It inserts
test fixtures as `clients_svc`; never use a project database. Without the socket
setting, these integration tests are explicitly skipped. The integration files share
one database and some check exact counts, so run them one file at a time
(`node --test --test-concurrency=1 tests/*.integration.test.js` in `client-service`).

Run `client-service/tests/migrations.sql` against that disposable database as
its test administrator using `psql -X -v ON_ERROR_STOP=1 -f
client-service/tests/migrations.sql` with the same connection settings. It
requires all migrations and rolls back its fixtures. It checks client and
document constraints, retention triggers, audit-table permissions, and transaction rollback when a
document or audit insert fails. These tests do not upload files or call AWS.
