# crm-extraction Lambda

Feature 6 (AI-assisted document onboarding), IDT-104. When an agent uploads an ID image for an onboarding job, this Lambda reads it with Amazon Textract and writes a draft (extracted fields + confidence) back to `documents.onboarding_job`.

```
upload to s3://crm-client-documents-<acct>/onboarding/{jobId}/<file>
  -> S3 event -> crm-extraction-queue -> crm-extraction (this Lambda)
       1. job Open -> ExtractionPending             (committed with its audit entry)
       2. download + check: JPEG / PNG / single-page PDF, max 5 MB
       3. Textract DetectDocumentText
       4. parse NRIC (labels) or passport (MRZ, confirmed against the printed page) into fields + confidence;
          a passport below the threshold gets a second read with Textract AnalyzeID, and an
          NRIC whose gender or name is below it asks Textract for both fields directly
       5. one transaction: draft + ExtractionReady (>= threshold) or ManualReview + audit
  unreadable file             -> ManualReview with extraction_error
  temporary error (throttling) -> SQS retries; on the 3rd attempt -> ManualReview
  3 failed receives            -> crm-extraction-dlq
```

The job only ever moves forward: every update checks the current status, so duplicate events and jobs the agent discarded mid-extraction are left alone. Audit entries (`agent_id = system:extraction`) record status and confidence changes, never the extracted values, and nothing is logged with names, ID numbers or dates of birth.

## Files

| Path | What |
|---|---|
| `src/handler.js` | Entry point: unpacks the SQS -> S3 event, calls `runExtraction()` |
| `src/extraction.js` | `runExtraction(bucket, key)`: the whole flow above |
| `src/parser.js` | Textract lines -> fields. NRIC check letter, passport MRZ check digits and OCR letter/digit fixes |
| `src/jobs.js` | All SQL (status-guarded updates) |
| `src/s3.js`, `src/textract.js`, `src/filetype.js`, `src/settings.js` | Download, Textract (`live` / `fixture`), file type check, settings |
| `../../migrations/001_onboarding_job.sql` | The `onboarding_job` table |
| `../../../infrastructure/extraction.yaml` | CloudFormation stack `crm-extraction` |
| `fixtures/images/` | Specimen IDs only: a mock NRIC and a mock Swedish passport built on the ICAO 9303 specimen (ERIKSSON ANNA MARIA), plus test variants (NRIC sideways, passport upside down, NRIC with glare that goes to ManualReview). Never real documents |
| `fixtures/textract/` | Real Textract responses for those images, named by the image's sha256 |
| `test-env/` | Local Postgres + S3 stand-in for integration tests |

## Run it locally

Run `npm install` once at the **repo root**. All commands below are from the repo root.

```bash
npm test --workspace crm-extraction                # unit tests: no Docker, no AWS
npm run test:integration --workspace crm-extraction  # builds dist/, starts test-env in Docker, runs, cleans up
npm run build --workspace crm-extraction           # bundle -> dist/index.js
```

Integration tests need Docker Desktop running and ports 5432 and 9090 free.

To run the handler by hand:

```bash
cd documents-service/lambdas/extraction
cp .env.example .env                    # local dummy values; .env is never committed
npm run test-env:up
node --env-file=.env scripts/invoke-local.js --new NRIC fixtures/images/nric-specimen-front.png
node --env-file=.env scripts/invoke-local.js onboarding/<jobId>/front.jpg   # a job you inserted with SQL
npm run watch --workspace crm-extraction   # extracts each job uploaded from the local frontend (stands in for S3 -> SQS)
npm run test-env:down
```

`test-env/` runs the team's `infrastructure/sql/setup-schemas.sql` and `local-passwords.sql`, then applies this service's migrations as `documents_svc`. It uses [Adobe S3Mock](https://github.com/adobe/S3Mock) as the local S3 because MinIO no longer publishes Docker images. It's temporary until the team has a shared `docker-compose.yml`.

Initialization uses `test-env/03-migrate-documents.sql`, which psql reads directly
to avoid executable-script permission failures on Docker Desktop bind mounts.
When adding a documents migration, add its `\i` statement there in filename
order. Initialization runs only for an empty PostgreSQL data directory; apply
new migrations separately to existing databases without recreating their data.

## Textract fixtures

`TEXTRACT_MODE=fixture` (local default) returns saved responses, so tests are offline and free. To add a fixture for a new **specimen** image:

```bash
AWS_PROFILE=<your profile> node scripts/capture-textract-fixture.js fixtures/images/<image>.png
```

This calls real Textract once (about US$0.0015 per image). `scripts/make-specimen-ids.py` (Python 3 + Pillow) regenerates the specimen images and their variants.

## Configuration

See `.env.example`. In AWS, `extraction.yaml` sets everything: database settings come from `crm-database` exports, `TEXTRACT_MODE=live`, `DB_SSL=true`, and `EXTRACTION_CONFIDENCE_THRESHOLD` (default 90) is a stack parameter.

## Deploy

Needs `crm-network`, `crm-database`, `crm-iam` and `crm-frontend` deployed first (the bucket's CORS rule imports `crm-frontend-AppUrl`). From the repo root:

```bash
npm run build:release --workspace crm-extraction   # build + the RDS CA bundle for DB_SSL_CA
aws cloudformation package --template-file infrastructure/extraction.yaml \
  --s3-bucket crm-deploy-<accountId> --s3-prefix crm-extraction --output-template-file packaged.yaml
aws cloudformation deploy --template-file packaged.yaml --stack-name crm-extraction \
  --capabilities CAPABILITY_IAM --region ap-southeast-1 \
  --role-arn arn:aws:iam::<accountId>:role/crm-cfn-deploy
```

Then apply each new file in `documents-service/migrations/` once, as `documents_svc`. Aurora is private, but the RDS Data API is on, so this works from a laptop with the `crm/db/documents` secret. Run every statement inside one transaction:

```bash
CLUSTER=$(aws cloudformation list-exports --query "Exports[?Name=='crm-database-ClusterArn'].Value" --output text)
SECRET=$(aws cloudformation list-exports --query "Exports[?Name=='crm-database-DocumentsDbSecretArn'].Value" --output text)
TX=$(aws rds-data begin-transaction --resource-arn "$CLUSTER" --secret-arn "$SECRET" --database postgres --query transactionId --output text)
aws rds-data execute-statement --resource-arn "$CLUSTER" --secret-arn "$SECRET" --database postgres \
  --transaction-id "$TX" --sql "<one statement>"          # repeat per statement
aws rds-data commit-transaction --resource-arn "$CLUSTER" --secret-arn "$SECRET" --transaction-id "$TX"
```

The Data API runs one statement per call, so `001_onboarding_job.sql` is two calls: the `CREATE TABLE` and the `CREATE INDEX`.

## Known limits and follow-ups

- **firstName / lastName** are a proposed split for the agent to review. NRIC names are split surname-first (`TAN AH KOW` -> `TAN` / `AH KOW`); passports use the MRZ's own surname / given names.
- **Passport date of birth** uses a two-digit year from the MRZ: years after the current year are read as 19xx.
- **Browser uploads (IDT-93)**: the bucket allows `PUT` only from the frontend's two origins: `crm-frontend-AppUrl` (the app domain) and its CloudFront domain (`crm-frontend-DistributionDomainName`). The Documents API's task role signs the URLs and holds `s3:PutObject` on `onboarding/*` plus `kms:GenerateDataKey` on the bucket key (`infrastructure/documents-service.yaml`).
- **DB TLS**: `build:release` packages the RDS CA bundle and the template sets `DB_SSL_CA`, so the Lambda verifies Aurora's certificate. A plain `npm run build` (local runs) has no bundle.
