# Client Service

Implemented: `GET /api/clients` (IDT-64), `GET /api/clients/:clientId` (IDT-60), manual `POST /api/clients` (IDT-58), and public `GET /health`. Client endpoints require an active, signed-in Agent. Admin and service callers are currently rejected.

Manual creation accepts an optional identity document and saves the client, any document reference,
Create audits and retry result together. Automated onboarding still depends on agreeing
document confirmation, trusted actor identity and failure recovery with Documents Service.
Accounts belong to the account owner; verification does not create one.

## Database ownership

Client Service owns four tables in the `clients` schema:

| Table | Purpose |
| --- | --- |
| `client` | Client profiles, current Agent assignment and onboarding job reference |
| `client_document` | Document metadata and references to files stored in S3 |
| `command_result` | Saved submission results for safe retries |
| `audit_log` | Records of client-related actions |

Migration `001_clients.sql` creates the client, document metadata and retry-result
tables. Shared schema setup creates the audit table. The upload/onboarding
workflow and its confirmation contract still need to be agreed with Documents Service.

The document table stores a bucket, object key and optional version ID, not the
file itself. Inserting a row does not upload a file to S3. A required `client_id`
references an existing client; client and document rows can be inserted in the
same database transaction. A database rollback does not undo an S3 upload, so
the confirmation workflow must handle that failure separately.

`uploaded_by` records the historical uploader. Future document endpoints must
check the client's current `assigned_agent_id` for Agent access. The trusted
uploader identity for `ClientSubmission` remains part of the pending contract.
The `clients_svc` role owns the tables created by the migration. Retention triggers
reject DELETE and TRUNCATE on client and document rows with SQLSTATE `P1001`.
As table owner, this role can disable those triggers. The administrator-owned
audit table grants the service only INSERT and SELECT access. Document
viewing endpoints are not implemented. Manual creation is now connected to the
frontend; existing client GET responses are unchanged.

## Code flow

- `src/server.js`: checks configuration/database availability, opens the HTTP listener and closes connections on shutdown.
- `src/app.js`: verifies authentication, requires the Agent role, validates query parameters and calls the client operations.
- `src/clients.js`: queries PostgreSQL using the verified Agent ID. A profile read holds a row share lock while its Read audit commits. Audit/commit failure prevents the profile response.
- `src/client-input.js`: validates client fields and document signatures, measures file size and computes SHA-256.
- `src/create-client.js`: claims the retry key, inserts the client and its Create audit, optionally uploads and records a document with its own Create audit, then completes the retry result in one SQL transaction.
- `src/document-storage.js`: conditionally uploads to S3 and verifies the existing object on a retry. It never deletes files after a failed/uncertain database commit.

Assignment uses `assigned_agent_id`; `created_by` is historical. A missing or inaccessible profile returns the same 404. Profile responses include identity and income fields; the list only includes summary fields. Responses use `Cache-Control: no-store`.

## Local configuration

From the repository root, run `npm install` to register the workspace. Copy `client-service/.env.example` to `client-service/.env` and replace placeholders locally.

For a fresh database, provision the shared schemas using
`infrastructure/sql/setup-schemas.sql` with the infrastructure administrator connection.
Then connect as `clients_svc` and apply `client-service/migrations/001_clients.sql`
once inside a transaction (for example, using `psql -X -v ON_ERROR_STOP=1
--single-transaction -f client-service/migrations/001_clients.sql`).

The consolidated initial migration has not been applied to Aurora as of 14 October
2026. For a local database with the previous client migrations, reset only the
client-service tables and functions with the local administrator, ensure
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
| `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE` | Where the backend obtains its own service token; scope is `crm/internal`. |
| `SERVICE_CLIENT_SECRET_ARN` | Credentials for that backend service token, separate from the Agent's login. |
| `COGNITO_SERVICE_CLIENT_IDS` | Identifies machine callers so they cannot be mistaken for human Agents. |
| `CORS_ALLOWED_ORIGINS` | Browser frontend origins allowed to read responses. |
| `CLIENT_DOCUMENTS_BUCKET` | Existing private S3 bucket for manual uploads; required for new client creation. |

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

### Manual creation

`POST /api/clients` accepts `multipart/form-data` with exactly one text field
`payload` (JSON client details) and an optional file field `document`. It requires an
`Idempotency-Key` UUID header as well as the Agent access token. The browser
must let FormData set the multipart Content-Type/boundary.

The payload uses the camelCase profile fields: `fullName`, optional `firstName`
and `lastName`, `identityType`, `identityNumber`, `dateOfBirth`, `gender`, optional
`countryOfBirth` and `nationality`, `email`, `phoneNumber`, `address`, `city`,
`state`, `country`, `postalCode`, `employmentStatus`, optional `occupation` and
`employerName`, `sourceOfIncome`, `annualIncomeBracket`, optional `expiryDate`,
and `reviewed: true`. Nationality is required for passports. Expiry is required only with an attached passport;
omit expiry when no file is attached, since it belongs to the document record.
Employment checks remain unchanged:
occupation and employer are required for employed/self-employed clients.
Age is 18–100, using UTC calendar dates; impossible dates and expired documents
are rejected. Phone numbers need an explicit +country code. Blank optional
fields become NULL. The server rejects extra fields, including caller-supplied
ownership, verification status, S3 addresses and onboarding job IDs.

One JPEG, PNG or PDF, at most 5 MiB, can optionally be attached. The server checks file signatures
and end markers rather than the filename/browser MIME, and calculates the size
and SHA-256. This is not malware scanning, full document parsing, or government
identity verification. NRIC/FIN and passport numbers receive format validation;
the Agent's explicit review confirms the manual submission. Successful creation
sets `Active`, with the signed-in Agent as creator and current assignee. Without
a file, verification is `Pending`, no document row is inserted, and S3 is never
called. With a reviewed file, verification is `Verified`; the Agent is the
uploader and the document source is `ManualUpload`. No bank account is created.

Success is HTTP 201 with `{ clientId, documentId: null, verificationStatus: "Pending" }`
without a file, or `{ clientId, documentId, verificationStatus: "Verified" }` with one.
The same Agent/key/details/file returns the same result without another upload
or audit. A different payload/file under a completed key returns 409. A replay
after the client has been reassigned returns 404. Duplicate email/phone returns
409; validation returns 400; unconfirmed upload/database outcomes return 503.
Retry an uncertain response with the same key, details and file.

### S3 configuration and recovery

Only when attaching a file, set `CLIENT_DOCUMENTS_BUCKET` in the backend environment to the existing bucket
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
to AWS. Without a bucket setting, GETs and creation without a file work; submissions
with a file fail with a storage-configuration error. Automated tests inject storage; there is no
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

The PostgreSQL test additionally requires a fresh disposable database named
`clients_api_test`, with shared setup and migration `001` applied as `clients_svc`, accessible through
a private Unix socket at `/tmp/crm-client-api.<suffix>` on port 55440. Set
`CLIENT_TEST_SOCKET` to that directory when running the same command. It inserts
test fixtures as `clients_svc`; never use a project database. Without the socket
setting, this integration test is explicitly skipped.

Run `client-service/tests/migrations.sql` against that disposable database as
its test administrator using `psql -X -v ON_ERROR_STOP=1 -f
client-service/tests/migrations.sql` with the same connection settings. It
requires migration `001` and rolls back its fixtures. It checks client and
document constraints, retention triggers, audit-table permissions, and transaction rollback when a
document or audit insert fails. These tests do not upload files or call AWS.
