# crm-extraction Lambda

Feature 6 (AI-assisted document onboarding), IDT-104. When an agent uploads an ID image for an onboarding job, this Lambda reads it with Amazon Textract and writes a draft (extracted fields + confidence) back to `documents.onboarding_job`.

```
upload to s3://crm-client-documents-<acct>/onboarding/{jobId}/<file>
  -> S3 event -> crm-extraction-queue -> crm-extraction (this Lambda)
       1. job Open -> ExtractionPending             (committed with its audit entry)
       2. download + check: JPEG / PNG / single-page PDF, max 5 MB
       3. Textract DetectDocumentText
       4. parse NRIC (labels) or passport (MRZ) into fields + confidence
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
| `fixtures/images/` | Specimen IDs only: a mock NRIC and the ICAO 9303 "Utopia" passport. Never real documents |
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
npm run test-env:down
```

`test-env/` runs the team's `infrastructure/sql/setup-schemas.sql` and `local-passwords.sql`, then applies this service's migrations as `documents_svc`. It uses [Adobe S3Mock](https://github.com/adobe/S3Mock) as the local S3 because MinIO no longer publishes Docker images. It's temporary until the team has a shared `docker-compose.yml`.

## Textract fixtures

`TEXTRACT_MODE=fixture` (local default) returns saved responses, so tests are offline and free. To add a fixture for a new **specimen** image:

```bash
AWS_PROFILE=<your profile> node scripts/capture-textract-fixture.js fixtures/images/<image>.png
```

This calls real Textract once (about US$0.0015 per image). `scripts/make-specimen-ids.py` (Python 3 + Pillow) regenerates the two specimen images.

## Configuration

See `.env.example`. In AWS, `extraction.yaml` sets everything: database settings come from `crm-database` exports, `TEXTRACT_MODE=live`, `DB_SSL=true`, and `EXTRACTION_CONFIDENCE_THRESHOLD` (default 90) is a stack parameter.

## Deploy

Needs `crm-network`, `crm-database` and `crm-iam` deployed first. From the repo root:

```bash
npm run build --workspace crm-extraction
aws cloudformation package --template-file infrastructure/extraction.yaml \
  --s3-bucket crm-deploy-<accountId> --output-template-file packaged.yaml
aws cloudformation deploy --template-file packaged.yaml --stack-name crm-extraction \
  --capabilities CAPABILITY_IAM --role-arn arn:aws:iam::<accountId>:role/crm-cfn-deploy
```

Then apply `documents-service/migrations/001_onboarding_job.sql` as `documents_svc`.

## Known limits and follow-ups

- **firstName / lastName** are a proposed split for the agent to review. NRIC names are split surname-first (`TAN AH KOW` -> `TAN` / `AH KOW`); passports use the MRZ's own surname / given names.
- **Passport date of birth** uses a two-digit year from the MRZ: years after the current year are read as 19xx.
- **Browser uploads (Sprint 2)**: the bucket has no CORS rules yet. The Documents API's presigned uploads will need CORS for `https://app.itsag3t1.com`, and its role needs `kms:GenerateDataKey` on `crm-extraction-ClientDocumentsKeyArn`.
- **DB TLS**: `DB_SSL=true` without a CA bundle makes `@crm/shared` connect without verifying Aurora's certificate (it logs a warning). Worth fixing team-wide by shipping the RDS CA bundle and setting `DB_SSL_CA`.
