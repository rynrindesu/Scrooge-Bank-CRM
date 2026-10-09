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
- `api` – calls the Client Service `POST /api/accounts/lookup` through `@crm/shared`.
  Switching only needs the environment variable, not a code change.

There is always **one lookup per file**, never one per row.

## The trigger message

```json
{ "triggeredBy": "EventDriven" | "Admin", "requestedBy": "<userId or null>", "requestId": "<uuid>" }
```

`requestId` is optional (the SQS message ID is used if it is missing). An `Admin` message must have `requestedBy`.
A malformed message is rejected and ends up in the dead-letter queue.

## Where things are

```
transaction-service/
├── migrations/                 001 ingestion_batch table, 002 transaction table
└── lambdas/ingestion/
    ├── index.js                Lambda entry point (index.handler)
    ├── .env.example            every setting, with dummy values
    ├── local/                  docker-compose files for a local SFTP server and S3 (MinIO)
    ├── src/
    │   ├── handler.js          reads the SQS message and checks it
    │   ├── message.js          what a valid message looks like
    │   ├── ingest.js           the main flow shown above
    │   ├── sftp/               connect, list and download files
    │   ├── transaction-file/   CSV parsing, row checks, checksum
    │   ├── accounts/           account lookup (stub and api)
    │   ├── storage/s3.js       saves the raw file to S3
    │   └── db/                 saves the batch, transactions and audit row
    └── tests/                  unit tests plus the integration folders below
```

It reuses `@crm/shared` for configuration, secrets, logging, database transactions and audit logging,
so there is no hand-written BEGIN/COMMIT, `console.log` or audit insert.

## Running the tests

Run these from the repository root. The first one needs nothing else installed.

```bash
npm test --workspace @crm/ingestion                       # unit tests, no Docker
npm run test:integration:db --workspace @crm/ingestion    # real PostgreSQL, started and removed by the test
```

The next ones need Docker containers:

```bash
npm run sftp:up --workspace @crm/ingestion                # local SFTP server
npm run test:integration --workspace @crm/ingestion       # SFTP

npm run s3:up --workspace @crm/ingestion                  # local S3 (MinIO)
npm run test:integration:s3 --workspace @crm/ingestion    # S3
npm run test:e2e --workspace @crm/ingestion               # whole flow (needs both containers)

npm run sftp:down --workspace @crm/ingestion              # stop and remove when finished
npm run s3:down --workspace @crm/ingestion
```

Notes:

- Run the S3 and end-to-end tests one after the other, not together. They share one bucket.
- The database tests start their own temporary PostgreSQL on a random local port and delete it afterwards.
  They never touch any PostgreSQL you already have running.
- All the containers and passwords here are local-only dummy values.

## Applying the migrations

Run `migrations/001` and then `002` **as the `transactions_svc` database user**, not as the admin.
The tables must be owned by `transactions_svc`; if an admin creates them, the Lambda gets "permission denied".
The `audit_log` table already comes from `infrastructure/sql/setup-schemas.sql`.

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

**Not done yet**

- Bundling with esbuild into `dist/` (and proving it runs without `node_modules`)
- `scripts/invoke-local.js` for a manual local run
- `infrastructure/ingestion.yaml` (Lambda, queue and dead-letter queue, schedule, queue policy, S3 bucket,
  security group, IAM role) and deployment

**Waiting on other part, or unconfirmed**

- Client Service lookup endpoint: the `api` response shape in this code is a provisional guess.
- The mock core-banking SFTP server and its sample files (so far tested against our own local copy of the file format).
- The `crm-iam` stack that provides the permissions boundary the role needs.

**Known limits**

- The SFTP server's identity is not verified (the secret has no host key).
- Not yet tried against real AWS (S3 with KMS, Aurora over TLS).
