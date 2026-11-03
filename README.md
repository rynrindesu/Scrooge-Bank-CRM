# project-2026-27T1-g3-t1

Scrooge Global Bank CRM (CS301 Solution Architecture, G3 T1). Six Node.js services on ECS, four Lambdas and a static frontend on AWS in `ap-southeast-1`.

- [Testing the current setup](#testing-the-current-setup)
- [Setting up from scratch](#setting-up-from-scratch)
- [Automatic deployment](#automatic-deployment)
- [Load and security tests](tests/load/README.md)
- [CI](#ci)
- [Local development](#setup-guide)

## Testing the current setup

| | |
|---|---|
| Application | https://app.itsag3t1.com |
| API | https://api.itsag3t1.com |
| Admin login | `admin@crm.com` |
| Agent login | `agent1@crm.com` |

Passwords and MFA details are in the final report only. The application requires MFA, so have an authenticator app ready.

To keep costs down, the API may be offline between demonstrations. If `https://api.itsag3t1.com` does not respond, contact the team.

**Quick check that the API is up.** With no token, this should return `401 UNAUTHENTICATED`:

```sh
curl -i https://api.itsag3t1.com/api/users
```

**Try each feature:**

| Feature | Sign in as | What to do |
|---|---|---|
| 1. Users | Admin | Create an Agent, then disable them |
| 2. Clients and accounts | Agent | Create a client with an identity document, then open an account. Use [`tests/load/fixtures/specimen.pdf`](tests/load/fixtures/specimen.pdf), never a real ID |
| 3. Transactions | Agent or Admin | View a client's transactions. Admins can also review ingestion runs |
| 4. Churn scoring | Admin, then Agent | Start a recalculation (returns `202 queued`), then view the scores |
| 5. Interactions and case summaries | Agent | Log an interaction, open a client's snapshot, and request a case summary |
| 6. Document onboarding | Agent | Upload a specimen document, review the extracted fields, then confirm |
| Audit trail | Admin | Open the Audit page to see each action above |

Agents can only see their own clients, and Admins can see all of them.

## Setting up from scratch

Everything is CloudFormation, in `infrastructure/`, with deploy commands at the bottom of most templates. Stacks that create IAM roles must use the `crm-cfn-deploy` role. You need the AWS CLI, Docker, Node.js 22, Python and `cfn-lint`, and a domain and hosted zone for your own URLs.

**Steps that can't be automated are marked MANUAL.**

Set these first (Git Bash or Linux):

```sh
REGION=ap-southeast-1
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
ROLE=arn:aws:iam::$ACCOUNT:role/crm-cfn-deploy
BUCKET=crm-deploy-$ACCOUNT
API=https://api.itsag3t1.com
export_of() { aws cloudformation list-exports --region $REGION --query "Exports[?Name=='$1'].Value" --output text; }
deploy() { aws cloudformation deploy --region $REGION --capabilities CAPABILITY_NAMED_IAM --role-arn $ROLE "$@"; }
npm ci
```

### 1. Foundations

| Order | Stack | Template | Notes |
|---|---|---|---|
| 1 | | | **MANUAL:** create the `crm-deploy-<accountId>` S3 bucket |
| 2 | `crm-iam` | `iam-deploy-role.yaml` | Needs someone with IAM admin rights. Deploy without `--role-arn` |
| 3 | `crm-network` | `network.yaml` | VPC, subnets, NAT gateways |
| 4 | `crm-cognito-dev` | `cognito.yaml` | Needs `DomainPrefix`. See `infrastructure/cognito-deployment.md`. **MANUAL:** create the `crm` resource server with the `internal` scope, which isn't in a template |
| 5 | `crm-security` | `security.yaml` | Needs the pool and client from step 4. Service client, hosted zone, API certificate |
| 6 | `crm-database` | `database.yaml` | Aurora and the database secrets |
| 7 | `crm-frontend` | `frontend.yaml` | For a custom domain, `CertificateArn` must be a certificate in `us-east-1` |
| 8 | `crm-mock-core-banking` | `mock-core-banking/template.yaml` | The simulated external bank |

### 2. Database (MANUAL)

Nothing applies these automatically. Aurora is in isolated subnets, so use the RDS Query Editor or Data API.

1. As the admin user, run `infrastructure/sql/setup-schemas.sql` and `setup-users.sql`, then set each role's password to match its secret. See `infrastructure/sql/README.md` and `infrastructure/users-aurora-setup.md`.
2. Deploy `crm-users-migrations` (`users-migrations.yaml`), then apply the `user-service` migrations with its migration runner.
3. Apply the other services' migrations, in number order and once each, as that schema's `<schema>_svc` user: `client-service`, `transaction-service`, `scoring-service`, `interaction-service`, `documents-service`.

### 3. Lambdas that services depend on

Always use `build:release`. It adds the RDS CA file that each stack's `DB_SSL_CA` points at, and a Lambda from a plain `build` fails when it connects to Aurora.

```sh
lambda() { # lambda <workspace> <template> <stack> [parameter overrides...]
  npm run build:release --workspace "$1"
  aws cloudformation package --template-file "infrastructure/$2.yaml" --s3-bucket $BUCKET --output-template-file packaged.yaml
  deploy --template-file packaged.yaml --stack-name "$3" ${4:+--parameter-overrides "${@:4}"}
}
lambda crm-extraction extraction crm-extraction
lambda @crm/ingestion ingestion crm-ingestion
```

### 4. Compute

```sh
deploy --template-file infrastructure/compute.yaml --stack-name crm-compute
```

This creates the ECS cluster, hosts, ALB, WAF, ECR repositories and the API's DNS record.

### 5. Remaining Lambdas

```sh
TOKEN_URL=$(export_of crm-security-CognitoDomain)/oauth2/token
SECRET=$(export_of crm-security-ServiceClientSecretArn)
API_ACCESS="CognitoTokenUrl=$TOKEN_URL ServiceClientSecretArn=$SECRET"
lambda crm-scoring scoring crm-scoring SignalsSource=api ComplaintSource=api TaskMode=api \
  ClientServiceUrl=$API TransactionServiceUrl=$API InteractionServiceUrl=$API $API_ACCESS
lambda @crm/case-summary case-summary crm-case-summary \
  ClientServiceUrl=$API TransactionServiceUrl=$API $API_ACCESS
```

### 6. Services

`user-service` has its own helper, which also works out its required proxy settings:

```sh
python infrastructure/services/user-service-deploy.py check --profile default --frontend-origin https://app.itsag3t1.com
python infrastructure/services/user-service-deploy.py deploy --profile default --frontend-origin https://app.itsag3t1.com
python infrastructure/services/user-service-deploy.py verify --profile default
```

The other five build and deploy the same way, from a clean commit, because the image tag is the commit SHA:

```sh
SHA=$(git rev-parse HEAD)
curl -fsSo certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
for pair in client:Client transaction:Transaction scoring:Scoring interaction:Interaction documents:Documents; do
  name=${pair%%:*}; title=${pair##*:}
  REPO=$(export_of crm-compute-${title}ServiceRepositoryUri)
  aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin "${REPO%%/*}"
  docker build --platform linux/amd64 -f $name-service/Dockerfile -t "$REPO:$SHA" .
  docker push "$REPO:$SHA"
  deploy --template-file infrastructure/$name-service.yaml --stack-name crm-$name-service --parameter-overrides ImageTag=$SHA
done
```

### 7. Finish

1. Point ingestion at the real services:
   ```sh
   lambda @crm/ingestion ingestion crm-ingestion AccountLookupMode=api ClientServiceUrl=$API $API_ACCESS
   ```
2. Build and upload the frontend. Put the API URL in `frontend/.env.production` as `VITE_API_URL`, `VITE_CLIENT_API_URL`, `VITE_TRANSACTION_API_URL`, `VITE_DOCUMENTS_API_URL`, `VITE_INTERACTION_API_URL`, `VITE_INTERACTION_SERVICE_URL` and `VITE_SCORING_API_URL`, then run `bash frontend/scripts/deploy.sh`.
3. **MANUAL:** create the default accounts, `admin@crm.com` and `agent1@crm.com`, through the application. The first Root Admin comes from `user-service/scripts/bootstrap-root.js`; see `infrastructure/users-aurora-setup.md`.
4. Set up [automatic deployment](#automatic-deployment).
5. Schedules start `DISABLED`. To turn them on, deploy `crm-ingestion` or `crm-scoring` with `ScheduleState=ENABLED`.

### Check it works

- In ECS, each service has 2 running tasks and healthy targets.
- `curl -i https://api.itsag3t1.com/api/users` returns `401`.
- Sign in and work through [each feature](#testing-the-current-setup).

### Tearing it down

Delete the service stacks, then `crm-compute`, to stop most of the hourly cost. Aurora data, Cognito and the frontend stay. To remove everything at the end of the project, also delete the remaining stacks. Stacks with data, such as `crm-database`, keep some resources on purpose, so check for leftover databases, snapshots, buckets and KMS keys, and for the NAT gateways, which bill all the time.

## Automatic deployment

`crm-cicd` (`infrastructure/cicd.yaml`) has one pipeline per service and Lambda, and one for the frontend. A push to `main` runs the pipeline of each component whose files changed: tests first, then build and deploy. Stack parameters keep their current values.

**To set it up**, after the stacks above exist:

```sh
deploy --template-file infrastructure/cicd.yaml --stack-name crm-cicd
```

**MANUAL:** approve the `crm-github` connection once, under Developer Tools > Settings > Connections. It needs someone allowed to install a GitHub App on the organisation. Then use **Release change** on each pipeline.

**Not automated:**

- **Database migrations.** Apply a new migration by hand before merging the code that needs it.
- **Shared stacks:** `crm-network`, `crm-database`, `crm-compute`, `crm-security`, `crm-iam`, `crm-frontend` and `crm-mock-core-banking`. Changes to their templates need a manual deploy.
- **First deploys.** Pipelines only update stacks that exist.

## CI

GitHub Actions runs CI on pull requests targeting `main` and pushes to `main`. It installs all npm workspaces, runs their tests, validates the CloudFormation templates, and builds the frontend. Changes to `shared/` run every package's
tests, including the frontend's Node.js tests. Packages without a test script are skipped.

To run the same checks locally, install Node.js 22 and Python 3.12, then run these commands from the repository root:

```sh
npm ci
npm test --workspaces --if-present
python -m pip install cfn-lint
cfn-lint "infrastructure/**/*.yaml"
npm run build --workspace frontend
```

## Setup Guide
#### 1. Open docker desktop
#### 2. Start the existing infrastructure
```
docker start crm-users-local-postgres-1
docker compose -f documents-service/lambdas/extraction/test-env/docker-compose.yml up -d --wait
docker start crm-ingestion-local-minio crm-mock-core-banking-sftp
```
#### 3. Align `.env` files

```sh
# Run from repo root; preserve existing .env files
for dir in user-service client-service transaction-service documents-service interaction-service scoring-service frontend documents-service/lambdas/extraction transaction-service/lambdas/ingestion; do
  [ -f "$dir/.env" ] || cp "$dir/.env.example" "$dir/.env"
done
```

Keep the updated templates' local ports, database schemas, storage and service URLs. Replace these placeholders:

| Files | Values to configure |
|---|---|
| All API `.env` files | `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, authorized `COGNITO_SERVICE_CLIENT_IDS` |
| `user-service/.env` | `COGNITO_DOMAIN`, runtime password in `DB_SECRET_JSON`, migration password in `MIGRATION_DB_SECRET_JSON`, your `AWS_PROFILE` |
| Client, Transaction, Documents, Interaction and Scoring `.env` files | `COGNITO_TOKEN_URL`, service credentials in `SERVICE_CLIENT_SECRET_JSON` |
| `frontend/.env` | Matching `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_DOMAIN` |

Use the team's development Cognito configuration and approved service credentials. Users database passwords must match those chosen during database creation.

Check `frontend/.env.local` for conflicting overrides, then restart the APIs and frontend. Do not commit `.env` files.

#### 4. Apply database migrations
Run these commands from the **repository root**, after PostgreSQL is ready and before starting the applications. **If you have already carried out migrations, skip this step.** Run migrations when initializing a fresh database or applying new migration files.

Check database readiness:

```sh
docker exec crm-users-local-postgres-1 pg_isready -h 127.0.0.1 -U postgres -d crm
docker exec crm-extraction-test-postgres-1 pg_isready -h 127.0.0.1 -U postgres -d postgres
```

Both should report `accepting connections`.


##### User Service

Ensure `user-service/.env` contains the database configuration, runtime credentials and separate `MIGRATION_DB_SECRET_*` credentials for `users_migrator`.

```sh
npm run migrate --workspace user-service
```

The User Service migration runner tracks applied migrations and applies only pending files. It is safe to rerun.

##### Client, Transaction, Interaction and Scoring Services

These are for **fresh feature database** whose service tables have not been created. **Do not rerun the entire block against an existing migrated database.** For an existing database, apply only the new, unapplied migration files in order.

```sh
(
  set -e

  # Client Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U clients_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f client-service/migrations/001_clients.sql \
    -f client-service/migrations/002_client_deactivation.sql \
    -f client-service/migrations/003_account_deposit_and_closure.sql \
    -f client-service/migrations/004_autofill_document.sql

  # Transaction Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U transactions_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f transaction-service/migrations/001_create_ingestion_batch.sql \
    -f transaction-service/migrations/002_create_transaction.sql \
    -f transaction-service/migrations/003_create_account_summary_index.sql

  # Interaction Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U interactions_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f interaction-service/migrations/001_interaction_tables.sql \
    -f interaction-service/migrations/002_interaction_types_and_channels.sql \
    -f interaction-service/migrations/003_client_insight.sql \
    -f interaction-service/migrations/004_client_insight_status.sql

  # Scoring Service — fresh database only
  PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U scoring_svc -d postgres \
    -v ON_ERROR_STOP=1 --single-transaction \
    -f scoring-service/migrations/001_scoring_tables.sql \
    -f scoring-service/migrations/002_risk_reasoning.sql \
    -f scoring-service/migrations/003_follow_up_task.sql
)
```
These commands use the shared local database password `localdev`. If a command fails, the block stops; earlier successful service migrations remain applied. Apply only missing migrations when continuing.

#### 5. Start each application
Run the following in a separate terminal
```sh
# User Service
npm run dev --workspace user-service

#Client Service
npm run dev --workspace client-service

#Transaction Service
npm run dev --workspace transaction-service

#Documents Service
npm run dev --workspace documents-service

#Interactions Service
npm run dev --workspace interaction-service

#Scoring Service
npm run dev --workspace scoring-service

#Frontend
npm run dev --workspace frontend -- --host 127.0.0.1 --port 5173 --strictPort
```

Check Service health
```sh
for port in 3001 3002 3003 3000 3005 3004; do
  curl --fail --silent --show-error "http://localhost:$port/health"
  printf '\n'
done
```
If all services are healthy, should return:
```sh
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
{"status":"ok"}
```

Open `localhost:5173` and sign in using cognito


#### Local Port Setup
| Component | Local port |
|---|---:|
| Frontend | 5173 |
| User API | 3001 |
| Client API | 3002 |
| Transaction API | 3003 |
| Documents API | 3000 |
| Interaction API | 3005 |
| Scoring API | 3004 |
| Existing users PostgreSQL | 5433 |
| Shared integration PostgreSQL | 5432 |
| Document S3 mock | 9090 |
| Ingestion MinIO | 9100 |
| Mock banking SFTP | 2222 |
