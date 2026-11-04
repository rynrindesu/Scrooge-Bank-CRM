# Transaction Ingestion Lambda

## What is this?

The bank's core system drops a CSV file of transactions onto an SFTP server every day.
This Lambda **picks those files up, checks every row, and saves the good ones to our database**,
so the CRM always has up-to-date transactions without anyone doing it by hand.

It never talks to the Transaction Service API. It reads from SFTP and writes straight to the
`transactions` schema in the database.

## The flow in one picture

```
  Daily schedule (02:00 SGT)  ─┐
                               ├─►  SQS queue  ─►  this Lambda
  Admin "re-run" button  ──────┘     (one message = one run)

  For each file in /outbound/ on the SFTP server (oldest first):

   1. Download it and compute its SHA-256 checksum
   2. Already ingested before (same checksum)?  ──yes──►  skip it, move on
   3. Save an untouched copy to S3      raw/transactions/YYYY/MM/DD/<file>
   4. Read the CSV and check every row
   5. Look up the accounts (one call for the whole file)
   6. In ONE database transaction, save together:
        • the valid transactions
        • a batch record (counts, status, rejected rows, checksum, ...)
        • an audit log entry
```

"Together" means all or nothing: if anything goes wrong, nothing from that file is saved.

## What counts as a good row?

A row is **rejected** (with the reason written down) if any of these is true:

- a required field is missing or blank
- the type, status, amount or date is in the wrong format, or the date is in the future
- the same transaction ID appears earlier in the same file
- the transaction ID is already in the database
- the account does not exist, or does not belong to the stated client
- the date is not on the day written in the file name

Rejected rows do **not** stop the run. They are recorded in the batch and the rest of the file is saved.

## What happens to each file (batch status)

| Status | When |
|---|---|
| **Successful** | No rows were rejected (a file with only a header counts too). |
| **PartiallySuccessful** | At least one row saved and at least one rejected. |
| **Failed** | The file is unreadable or has the wrong header, every row was rejected, or something broke (SFTP, S3, the database, the account lookup). |

## When something breaks

- **A bad file or bad rows** is a normal result: it is recorded and the run carries on to the next file.
- **A system problem** (SFTP, S3, database, account lookup) rolls back that file, saves a separate
  **Failed** batch with a short safe message, **stops the run**, and ends normally so SQS does not retry
  something that will fail the same way. An admin re-triggers once it is fixed.
- If even the Failed record cannot be saved, the Lambda raises an error so SQS retries the message.
- Error messages stored in the database are fixed, safe text. Raw database or server errors are never stored or logged.

## Skipping files we already have

A file is skipped when an earlier batch with the **same checksum** is `Successful` or `PartiallySuccessful`.
Failed batches are retried on the next run.

> the rejected rows of a partial file are **not retried**, and an Admin re-trigger skips it as well.
> Only a changed file (new checksum) is processed again.

## Account check (stub vs api)

Row ownership (does this account belong to this client?) needs the Client Service, which is not ready.
So the lookup has two modes, picked by one setting, `ACCOUNT_LOOKUP_MODE`:

- `stub` – reads a local JSON file of accounts (used now).
- `api` – calls the Client Service `POST /api/accounts/lookup` through `@crm/shared`, with a service token.
  Switching only needs the environment variable, not a code change. The request is
  `{ "accountIds": [...] }` and the answer is `{ "accounts": [{ "accountId", "clientId", "accountStatus" }] }`:
  every existing account (Closed ones too), with unknown accounts left out.

The lookup is made **per file**, never per row. Client Service accepts at most 100 accounts per call, so a
file's distinct accounts are sent in groups of 100: one call for most files, more only for a file with over 100
different accounts. The answers are merged, and an account that comes back in two answers is an error.

## The trigger message

```json
{ "triggeredBy": "EventDriven" | "Admin", "requestedBy": "<userId or null>", "requestId": "<uuid>" }
```

`requestId` is optional (the SQS message ID is used if it is missing). An `Admin` message must have `requestedBy`.
A malformed message is rejected and ends up in the dead-letter queue.

## Where things are

```
transaction-service/
├── migrations/                      001 ingestion_batch table, 002 transaction table
└── lambdas/ingestion/
    ├── index.js                     Lambda entry point (handler = index.handler)
    ├── package.json                 dependencies, and the test/build scripts
    ├── .env.example                 every setting, with dummy values
    ├── README.md                    this file
    ├── local/                       docker-compose files: local SFTP server, local S3 (MinIO), local PostgreSQL
    ├── scripts/
    │   ├── build.js                 bundles the Lambda into dist/ with esbuild
    │   ├── verify-bundle.js         checks that dist/ runs on its own
    │   └── invoke-local.js          calls the handler with an SQS event (used by test:bundle)
    ├── dist/                        the packaged Lambda (made by `npm run build`, never committed)
    ├── src/
    │   ├── handler.js               receives the SQS event, validates each message, runs the ingestion, lets SQS retry on unexpected errors
    │   ├── message.js               validates the trigger message {triggeredBy, requestedBy, requestId}
    │   ├── ingest.js                the main flow: each file's checksum, skip check, S3, validation, save; failure handling
    │   ├── errors.js                the error types (SFTP, invalid file, account lookup, storage)
    │   ├── logger.js                the shared JSON logger, set up for this Lambda
    │   ├── sftp/
    │   │   ├── index.js             credentials, connect, list and download files
    │   │   └── files.js             keeps transactions_YYYYMMDD.csv names oldest first, and picks out the unsupported ones
    │   ├── transaction-file/
    │   │   ├── index.js             reads one downloaded file: checksum, parse, row checks
    │   │   ├── csv.js               parses the CSV and checks the header
    │   │   ├── validate.js          the per-row rules (format, future date, duplicate in the file)
    │   │   ├── external-checks.js   rejects rows already in the DB or with an unknown/wrong-client account
    │   │   └── checksum.js          SHA-256 of the file's exact bytes
    │   ├── accounts/
    │   │   ├── index.js             picks stub or api from ACCOUNT_LOOKUP_MODE
    │   │   ├── stub.js              account lookup from a local JSON file
    │   │   └── api.js               account lookup from client-service
    │   ├── storage/s3.js            saves the original file to S3 (raw/transactions/YYYY/MM/DD/)
    │   └── db/
    │       ├── ingestion-batch.js   saves batch + transactions + audit row in one transaction; checksum skip lookup
    │       └── transactions.js      finds which transaction IDs already exist
    └── tests/
        ├── *.test.js                unit tests, no Docker (npm test)
        ├── fixtures/                accounts.json used by tests
        ├── integration/             SFTP tests against the local container, plus the sample CSV files
        ├── integration-db/          tests against a disposable real PostgreSQL container
        ├── integration-s3/          tests against local S3 (MinIO)
        ├── integration-e2e/         the whole flow from source
        └── integration-bundle/      runs the packaged dist/ Lambda for real
```

It reuses `@crm/shared` for configuration, secrets, logging, database transactions and audit logging,
so there is no hand-written BEGIN/COMMIT, `console.log` or audit insert.

## Running the tests

Run these from the repository root. The first one needs nothing else installed.

```bash
npm test --workspace @crm/ingestion                       # unit tests, no Docker
```

The rest need Docker running. The database tests start and remove their own PostgreSQL container, so they need no `up`
step; the SFTP and S3 tests need those two containers started first:

```bash
npm run test:integration:db --workspace @crm/ingestion    # real PostgreSQL 16 container, started and removed by the test

npm run sftp:up --workspace @crm/ingestion                # local SFTP server
npm run test:integration --workspace @crm/ingestion       # SFTP

npm run s3:up --workspace @crm/ingestion                  # local S3 (MinIO)
npm run test:integration:s3 --workspace @crm/ingestion    # S3
npm run test:e2e --workspace @crm/ingestion               # whole flow (needs both containers)

npm run sftp:down --workspace @crm/ingestion              # stop and remove when finished
npm run s3:down --workspace @crm/ingestion
```

And one that checks the packaged Lambda (see the next section; it builds `dist/` first and needs both containers):

```bash
npm run test:bundle --workspace @crm/ingestion
```

Notes:

- Run the S3, end-to-end and bundle tests one after the other, not together. They share one bucket.
- Database tests automatically start and remove temporary PostgreSQL containers. No manual database setup is needed.
- If a test is interrupted before cleanup, run `npm run db:clean-test --workspace @crm/ingestion` to remove leftover test containers.
- All the containers and passwords here are local-only dummy values.

## Building and running the packaged Lambda

AWS runs one bundled file, not the source folder. `esbuild` packs the Lambda's code, the parts of `@crm/shared`
it uses, and every npm package it needs into `dist/index.js` (set the Lambda handler to `index.handler`).

```bash
npm run build --workspace @crm/ingestion           # makes dist/index.js (about 2.7 MB, not minified)
npm run verify:bundle --workspace @crm/ingestion   # proves dist/ runs on its own (see below)
npm run build:release --workspace @crm/ingestion   # for deploying: also adds the RDS CA bundle, which the stack's DB_SSL_CA points at
```

Three optional native dependencies (*.node, cpu-features and pg-native) are excluded from the bundle because they are not required for the Lambda to run.

Testing the bundle: npm run test:bundle (see Running the tests) automatically builds the Lambda, verifies that it runs independently without the repository's node_modules, and tests the ingestion workflow against local SFTP, MinIO and a temporary PostgreSQL database.

The tests simulate SQS events without requiring an actual AWS SQS queue. All ingestion operations use local services, so no AWS deployment is needed.

## Local database for manual runs (optional)

Automated tests create and remove their own PostgreSQL containers, so this setup is not required for testing.

To manually invoke the Lambda with a persistent local database:

- `npm run db:up` — Start PostgreSQL and apply migrations on first setup.
- `npm run db:down` — Stop PostgreSQL while keeping its data.
- `npm run db:reset` — Delete the database and recreate it.

The default connection settings are in `.env.example`.

## Applying the migrations

Run `migrations/001` and then `002` **as the `transactions_svc` database user**, not as the admin.
The tables must be owned by `transactions_svc`; if an admin creates them, the Lambda gets "permission denied".
The `audit_log` table already comes from `infrastructure/sql/setup-schemas.sql`.
(`npm run db:up` does all of this for the local database, in the right order.)

## Status

**Done and tested locally**

- Message handling and checks (SQS trigger, dead-letter on bad messages)
- SFTP download, CSV parsing and every row rule
- Account lookup (stub mode, and api mode against a fake)
- Duplicate detection (inside the file and in the database)
- Raw file saved to S3 before parsing
- Skipping files already ingested
- One database transaction for transactions, batch and audit entry, with rollback and Failed batches
- Migrations, checked against the real `setup-schemas.sql`
- esbuild bundle in `dist/`, shown to run without `node_modules` and to ingest over a real SFTP connection
- `scripts/invoke-local.js` for a manual local run, with sample events

**Not done yet**

- `infrastructure/ingestion.yaml` (Lambda, queue and dead-letter queue, schedule, queue policy, S3 bucket,
  security group, IAM role) and deployment

**Waiting on other part, or unconfirmed**

- Client Service lookup endpoint: the `api` response shape in this code is a provisional guess.
- The mock core-banking SFTP server and its sample files (so far tested against our own local copy of the file format).
- The `crm-iam` stack that provides the permissions boundary the role needs.

**Known limits**

- The SFTP server's identity is not verified (the secret has no host key).
- Not yet tried against real AWS (S3 with KMS, Aurora over TLS).

## Trying the Admin "Run ingestion now" button locally

In AWS the queue is connected to the Lambda, so a message from the button starts a run by itself. A local queue has nothing
attached, so the message would just wait. `npm run worker:local --workspace @crm/ingestion` plays that part on your computer:
it watches the local queue, runs the real handler for each message (through `scripts/invoke-local.js`), and then deletes the
message, retries it, or drops it after 3 failed tries, as SQS would.

1. Start a local SQS-compatible queue and point transaction-service at it (`INGESTION_QUEUE_URL` and `AWS_ENDPOINT_URL_SQS`
   in `transaction-service/.env`, see its `.env.example`). The worker reads those two settings from that file.
2. Make sure the local database, S3 (MinIO) and mock SFTP are up, as for `invoke:local`.
3. Run `npm run worker:local --workspace @crm/ingestion` and leave it running.
4. Click **Run ingestion now** on the Ingestion Runs screen. A few seconds later the run shows in the history with
   **Triggered By: Admin**, if there was a new or failed file to load. Otherwise every file is skipped and no batch is saved.

The worker refuses any queue that is not on this computer, so it can never pick up a message from the real queue.
