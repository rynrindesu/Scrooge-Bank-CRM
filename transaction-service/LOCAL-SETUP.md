# Local setup for transaction-service: seeing the transaction data

How to run the pieces on your machine so that transactions, ingestion batches and audit entries show up in the frontend.
Everything here is local and nothing calls AWS. The container names are the ones the repo's own compose files create. Run every
command from the repo root unless it says otherwise.

## 1. Docker and services

Open Docker Desktop first. Then start the databases and storage.

The users database (port 5433), which user-service needs for logins:

```bash
docker start crm-users-local-postgres-1
```

The shared Postgres (port 5432), which holds the transactions and audit data:

```bash
docker compose -f documents-service/lambdas/extraction/test-env/docker-compose.yml up -d --wait
```

MinIO (port 9100), the stand-in for S3 where the raw files are saved:

```bash
npm run s3:up --workspace @crm/ingestion
```

The mock bank SFTP server on port 2222. It serves `mock-core-banking/local-outbound`:

```bash
LOCAL_SFTP_PORT=2222 docker compose up -d sftp
```

The fake queue for the "Run ingestion now" button. The first time, create the container as shown in the commented block in
`.env.example`; after that:

```bash
docker start crm-local-sqs
```

Create the queue again every time, because the fake queue forgets it on restart:

```bash
curl -s "http://127.0.0.1:9324/?Action=CreateQueue&QueueName=crm-ingestion-queue"
```

Check that the containers are up:

```bash
docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}' | grep -E "minio|sftp|sqs|postgres"
```

Make sure the four queue lines are uncommented in `transaction-service/.env` (`INGESTION_QUEUE_URL`, `AWS_ENDPOINT_URL_SQS`,
and the two dummy keys). If they are not, "Run ingestion now" answers 503.

Then start each of these in its own terminal.

The worker, which plays the queue-to-Lambda link. Without it the button queues the message and nothing runs:

```bash
npm run worker:local --workspace @crm/ingestion
```

The services the transaction pages need:

```bash
npm run dev --workspace user-service
```

```bash
npm run dev --workspace client-service
```

```bash
npm run dev --workspace transaction-service
```

```bash
npm run dev --workspace interaction-service
```

`documents-service` and `scoring-service` (`npm run dev --workspace <name>`) are not needed for the transaction features. The
health check below lists their ports, so skip those two if you do not start them.

The frontend:

```bash
npm run dev --workspace frontend -- --host 127.0.0.1 --port 5173 --strictPort
```

Check every service is healthy (each should print `{"status":"ok"}`):

```bash
for port in 3001 3002 3003 3005 3000 3004; do
  curl --fail --silent --show-error "http://localhost:$port/health"
  printf '\n'
done
```

Open http://localhost:5173 and sign in with Cognito as an Admin. Have an Agent account ready too.

## 2. Start clean

Remove the local CSV files. This deletes the generated files in `local-outbound`:

```bash
rm mock-core-banking/local-outbound/transactions_*.csv
```

Clear the ingested transactions and ingestion batches, so the next ingestion starts from nothing (already ingested files are
otherwise skipped). This deletes your local transaction data:

```bash
docker exec crm-extraction-test-postgres-1 psql -U postgres -c "TRUNCATE transactions.transaction, transactions.ingestion_batch"
```

Check that both counts are 0:

```bash
docker exec crm-extraction-test-postgres-1 psql -U postgres -At -c "select (select count(*) from transactions.ingestion_batch), (select count(*) from transactions.transaction)"
```

## 3. File ingestion

**3a. The 01:00 SGT file generation on the mock bank.** This writes yesterday's file into `local-outbound`, exactly what the cron
job on the EC2 server does. Add `-- --date 2026-10-28` to pick a day:

```bash
(cd mock-core-banking && npm run generate)
```

**Or generate 90 days.** This writes 90 daily files, ending yesterday. The generator may refuse or skip files that already exist,
so read what it prints. Add `--force` only if you accept overwriting them:

```bash
(cd mock-core-banking && npm run backfill)
```

**3b. The 02:00 SGT ingestion run.** This runs the ingestion once, as the schedule would:

```bash
npm run invoke:local --workspace @crm/ingestion
```

By default it simulates a scheduled message (`triggeredBy: EventDriven`, `requestedBy: null`), the same as the EventBridge rule
sends. It needs only the database, MinIO and the SFTP container. The batch's audit row then shows no Admin as the requester,
which is how you tell it apart from the button.

**Or send the same scheduled message through the queue**, so that the worker handles it, as in AWS:

```bash
curl -s "http://127.0.0.1:9324/000000000000/crm-ingestion-queue" --data-urlencode "Action=SendMessage" --data-urlencode 'MessageBody={"triggeredBy":"EventDriven","requestedBy":null}'
```

`worker:local` must be running to pick it up. If it does not, use `invoke:local` above.

Ingestion lists the SFTP folder and ingests every file it has not ingested yet. A file whose batch is already Successful or
Partially Successful is skipped, and a Failed one is tried again on the next run (see [the ingestion Lambda's README](lambdas/ingestion/README.md)).

## 4. More files to ingest

**A clean file.** Generate one valid file for a Singapore day that is not in `local-outbound` yet (it must be a completed day):

```bash
(cd mock-core-banking && npm run generate -- --date 2026-01-01)
```

This writes `transactions_20260101.csv` into `local-outbound`, which the SFTP container serves. In the frontend, go to the
Ingestion page and click "Run ingestion now". The queue gets a message, the worker picks it up and runs the real ingestion. The
batch shows as Successful with its counts. While the run is followed (up to 90 seconds), the page checks
`GET /api/transactions/ingest/status` every 3 seconds. Those checks are not audited.

**A file with bad rows (Partially Successful).** This generates yesterday's file with deliberately bad records, overwriting any
existing one:

```bash
(cd mock-core-banking && npm run generate:errors)
```

Run ingestion again. The batch shows as Partially Successful, with accepted and rejected counts.

**Corrupted or unsupported files (Failed).** Look at the sample, then copy it in:

```bash
ls mock-core-banking/fixtures/samples/wrong-header
```

```bash
cp mock-core-banking/fixtures/samples/wrong-header/* mock-core-banking/local-outbound/
```

This puts a file with the wrong column header in the SFTP folder. Then make a badly named file from one you generated above:

```bash
cp mock-core-banking/local-outbound/transactions_20260101.csv mock-core-banking/local-outbound/transactions_20261340.csv
```

`20261340` is not a real date, so it counts as an unsupported file name. Run ingestion. Both appear as Failed. A Failed file is
tried again on every later run, so each run adds another Failed batch for it.

**External connection failure.** Stop the mock bank so the Lambda cannot connect:

```bash
docker stop crm-mock-core-banking-sftp
```

Run ingestion. The batch is Failed with "Could not connect to the SFTP server". Then bring it back:

```bash
docker start crm-mock-core-banking-sftp
```

**90 days of files.** Generate them with the backfill command in step 3a, then run ingestion once from the Ingestion page. Ninety files
take longer than one, so run the backfill and the ingestion first and look at the finished batches.

## 5. Cleanup afterwards

This stops these containers without deleting them, so next time you can use plain `docker start` on them:

```bash
docker stop crm-mock-core-banking-sftp crm-ingestion-local-minio crm-local-sqs
```
