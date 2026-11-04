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

Everything is CloudFormation, in `infrastructure/`, with deploy commands at the bottom of most templates. Stacks that create IAM roles must use the `crm-cfn-deploy` role. You need the AWS CLI, Docker, Node.js 22, Python and `cfn-lint`, and a registered domain for your own URLs. `crm-security` creates its hosted zone.

**Steps that can't be automated are marked MANUAL.**

**In a new AWS account, first:**

- `security.yaml` (the `CognitoDomain` output) has this account's Cognito domain hardcoded. Change it to match your `DomainPrefix`.
- `crm-iam` gives an IAM group permission to use the deploy role. Create a group called `TeamReadOnly`, or pass your own group as `TeamGroupName`.
- Replace `itsag3t1.com` with your domain in the commands below.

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
| 4 | `crm-cognito-dev` | `cognito.yaml` | Pass `DomainPrefix`, `ProductionFrontendOrigin=https://app.<domain>` and `SignInUrl=https://app.<domain>/`. Without the origin, step 6's `user-service` check fails. See `infrastructure/cognito-deployment.md` |
| 5 | `crm-security` | `security.yaml` | Needs the pool and client from step 4. Service client, hosted zone, API certificate. **MANUAL:** the stack waits until the certificate validates, so while it runs, copy the new hosted zone's 4 name servers to the domain's registration (Route 53 > Registered domains > Edit name servers) |
| 6 | `crm-database` | `database.yaml` | Aurora and the database secrets |
| 7 | `crm-frontend` | `frontend.yaml` | For a custom domain, `CertificateArn` must be a certificate in `us-east-1` |
| 8 | `crm-mock-core-banking` | `mock-core-banking/template.yaml` | The simulated external bank. Upload its files first (below), because the server downloads them when it starts |

Before deploying the mock bank:

```sh
aws s3 sync mock-core-banking/ "s3://$BUCKET/mock-core-banking/" --exclude "*" \
  --include "setup/*" --include "generate-transactions/*" --include "fixtures/accounts.json" --exclude "*/__pycache__/*"
```

### 2. Database (MANUAL)

Nothing applies these automatically. Aurora is in isolated subnets, so use the RDS Query Editor or Data API.

1. Deploy `crm-users-migrations` (`users-migrations.yaml`). It creates the `users_migrator` password, which the next step needs.
2. As the admin user, run `infrastructure/sql/setup-schemas.sql` and `setup-users.sql`, then set each role's password to match its secret, including `users_migrator` from `crm/db/users-migrator`. See `infrastructure/sql/README.md` and `infrastructure/users-aurora-setup.md`.
3. Apply the `user-service` migrations (below).
4. Apply the other services' migrations, in number order and once each, as that schema's `<schema>_svc` user: `client-service`, `transaction-service`, `scoring-service`, `interaction-service`, `documents-service`.

**Running the `user-service` migrations.** `user-service/scripts/migrate.js` needs a direct connection to Aurora as `users_migrator`, and there's currently no ready-made way to get one. Aurora is in isolated subnets, the temporary tunnel used for the first setup has been removed, and the running service must never receive the migration secret. Use one of these:

- **Temporary private access:** add a stack that gives you a private path into the VPC, then run this with the Aurora writer as `DB_HOST`, keeping TLS verification on, and delete the stack afterwards:
  ```sh
  DB_SCHEMA=users DB_SSL=true DB_SSL_CA=certs/global-bundle.pem MIGRATION_DB_SECRET_ARN=$(export_of crm-users-migrations-MigrationDbSecretArn) \
    node user-service/scripts/migrate.js
  ```
- **RDS Data API:** using the `crm/db/users-migrator` secret, run the same steps as `migrate.js` in one transaction: `SET LOCAL ROLE users_owner`, `SET LOCAL search_path = users`, create `schema_migration`, then apply each file one statement at a time and record its name.

Neither has been run from this guide. The first setup used the tunnel.

### 3. Lambdas that services depend on

Always use `build:release`. It adds the RDS CA file that each stack's `DB_SSL_CA` points at, and a Lambda from a plain `build` fails when it connects to Aurora.

```sh
lambda() { # lambda <workspace> <template> <stack> [parameter overrides...]
  npm run build:release --workspace "$1" || return 1
  aws cloudformation package --template-file "infrastructure/$2.yaml" --s3-bucket $BUCKET --output-template-file packaged.yaml || return 1
  deploy --template-file packaged.yaml --stack-name "$3" ${4:+--parameter-overrides "${@:4}"}
}
lambda crm-extraction extraction crm-extraction
# A new mock bank gets a new Elastic IP, and the Lambda may only open SFTP connections to that address.
lambda @crm/ingestion ingestion crm-ingestion SftpEgressCidr=$(export_of crm-mock-core-banking-PublicIp)/32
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
3. **MANUAL:** create the first Root Admin. The script is in the `user-service` image, and the task definition has what it needs, so run it as a one-off task inside the VPC. It emails an invitation to the address you give:
   ```sh
   TASK_DEF=$(aws cloudformation describe-stacks --region $REGION --stack-name crm-user-service \
     --query "Stacks[0].Outputs[?OutputKey=='TaskDefinitionArn'].OutputValue" --output text)
   aws ecs run-task --region $REGION --cluster $(export_of crm-compute-ClusterName) --task-definition "$TASK_DEF" \
     --overrides '{"containerOverrides":[{"name":"user-service","command":["node","user-service/scripts/bootstrap-root.js","<email>","<first name>","<last name>"]}]}'
   ```
   Check `/ecs/user-service` for `Root Admin ready`. This hasn't been run from this guide; the first setup ran the script over the tunnel.
4. **MANUAL:** signed in as the Root Admin, create the default accounts, `admin@crm.com` and `agent1@crm.com`, through the application.
5. Set up [automatic deployment](#automatic-deployment).
6. Schedules start `DISABLED`. To turn them on, deploy `crm-ingestion` or `crm-scoring` with `ScheduleState=ENABLED`.

### Check it works

- In ECS, each service has 2 running tasks and healthy targets.
- `curl -i https://api.itsag3t1.com/api/users` returns `401`.
- Sign in and work through [each feature](#testing-the-current-setup).

### Pausing between sessions

Once everything has been deployed, these take the system down and bring it back with one command each. Add `-- --dry-run` to see what would change without changing anything.

```sh
npm run env:down   # delete the service stacks and crm-compute, remove their images and logs, then stop Aurora
npm run env:up     # start Aurora, then redeploy crm-compute and all six services from the current commit
```

- **Kept:** Aurora's data, Cognito users, the frontend, the Lambda stacks, `crm-cicd`, the network and the mock bank, so nothing needs seeding or migrating again. Nothing here can delete the database.
- **`env:down`** asks you to type a confirmation. It deletes CloudWatch logs and ECR images, so save any reports first.
- **`env:up`** needs Docker, Python and `cfn-lint`, and a clean commit, because image tags are the commit SHA. Run it from an up-to-date `main`. It takes about an hour. For load tests, add `-- --test-client-cidr <your-ip>/32`.
- **AWS restarts a stopped Aurora cluster after 7 days,** so run `env:down` again if a gap lasts longer.
- **Still billing while down:** the NAT gateways, plus a little for Aurora storage.

**If changes were merged while paused,** `env:up` deploys the services itself, from the commit you're on, so update first. Failed runs don't retry on their own.

```sh
git switch main
git pull
npm run env:up
```

| Component | While paused | After `env:up` |
|---|---|---|
| Six services | The job fails at its stack check, as expected, and doesn't retry | Up to date, because `env:up` builds them from your commit |
| Four Lambdas | The job still deploys, because it doesn't need compute | Already up to date |
| Frontend | The job still deploys, so the site updates, but it can't reach the API | Already up to date |

Afterwards, check the repo's **Actions** tab. Failed service jobs from the pause are expected, but a failed Lambda or frontend job is a real failure. To retry one, run the **Deploy** workflow by hand, as described under [Automatic deployment](#automatic-deployment). Once the system is back up, pushes to `main` deploy automatically again.

**If a merged change added a migration,** apply it before deploying the code that needs it. `env:up` doesn't apply migrations, so start Aurora first:

```sh
aws rds start-db-cluster --db-cluster-identifier crm-aurora --region ap-southeast-1
aws rds wait db-cluster-available --db-cluster-identifier crm-aurora --region ap-southeast-1
# apply the new migration, then:
npm run env:up
```

A Lambda that needs the new table may already have deployed during the pause, and it will fail if it runs before the migration is applied.

**If a merged change edited a shared stack's template,** `env:up` deploys the current `compute.yaml`, but the others, such as `frontend.yaml`, need a manual deploy.

### Tearing it down

`npm run env:down` stops most of the hourly cost. To remove everything at the end of the project, also start Aurora if it's stopped, then delete the remaining stacks. Stacks with data, such as `crm-database`, keep some resources on purpose, so check for leftover databases, snapshots, buckets and KMS keys, and for the NAT gateways, which bill all the time.

**If you delete `crm-compute` by hand instead of using `env:down`,** delete the 6 ECR repositories (`user-service`, `client-service`, `transaction-service`, `scoring-service`, `interaction-service`, `documents-service`). The stack keeps them when it's deleted, and because their names are fixed, the next deploy fails with "already exists". Deleting them also deletes their images, so rebuild and push before deploying the service stacks. The services' `/ecs/<service>` log groups and `/aws/lambda/crm-user-service-auth-audit` are also kept and have fixed names, so delete those too. The `user-service` audit bucket is kept as an archive, and a redeploy creates a new one.

## Branches and releases

All changes go through `staging` before they reach production:

1. **Start:** update `staging` and create your branch from it.

   ```sh
   git switch staging
   git pull
   git switch -c feature/your-feature-name
   ```

2. **Review:** push it and open a pull request into `staging`. It needs 1 approval and passing CI.
3. **Release:** once `staging` is tested and the team agrees, open a pull request from `staging` into `main`. It needs 1 approval and passing CI. Merging it deploys to production.

| | `staging` | `main` |
|---|---|---|
| Direct pushes | Blocked | Blocked |
| Pull requests from | Any branch | `staging` only, enforced by the `Source is staging` check |
| Approvals required | 1 | 1 |
| Deploys to AWS | No | Yes, automatically |

**Merge `staging` into `main` with a merge commit, never squash or rebase.** Otherwise the two branches' histories split, and later releases show old changes again or conflict. Afterwards, `staging` may show as behind `main` by the merge commit, which is normal.

**Urgent fixes** take the same route: a branch off `staging`, then `staging` into `main`.

**`staging` has no AWS environment of its own.** Merging into it runs CI, which covers tests, template checks and the frontend build. Test behaviour locally with `docker compose up` before releasing. The production deploy roles only trust `main`, so nothing on `staging` can reach AWS.

## Automatic deployment

A merge to `main`, which only comes from `staging` (see [Branches and releases](#branches-and-releases)), runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which deploys each component whose files changed: tests first, then build and deploy. Deploys of one component run in order, and stack parameters keep their current values. Changes to Markdown files deploy nothing.

GitHub Actions signs in to AWS with OIDC, so no AWS key or GitHub token is stored. The roles in `crm-cicd` (`infrastructure/cicd.yaml`) only trust the `main` branch of this repository. A CodeConnections connection or a fine-grained token isn't used, because both need organisation-level approval, which this organisation doesn't grant.

**To set it up**, after the stacks above exist:

1. **MANUAL:** as someone with IAM admin rights, deploy the OIDC provider once. It doesn't use the deploy role:

   ```sh
   aws cloudformation deploy --template-file infrastructure/github-oidc.yaml --stack-name crm-github-oidc --region ap-southeast-1
   ```

2. Deploy the roles:

   ```sh
   deploy --template-file infrastructure/cicd.yaml --stack-name crm-cicd
   ```

3. **MANUAL:** in the repo, go to **Settings > Secrets and variables > Actions > Variables** and add a repository variable named `AWS_ACCOUNT_ID`, set to your account ID.

**To deploy without a push:** open the **Actions** tab, choose **Deploy**, then **Run workflow**, and pick a component or `all`. It must run from `main`, because the roles reject other branches.

**If the repository moves:** `GitHubSubject` in `crm-cicd` holds the repository's owner and ID numbers, so it needs updating to match. If sign-in fails with access denied, compare it with the token's `sub` claim.

**Not automated:**

- **Database migrations.** Apply a new migration by hand before merging `staging` into `main`. `staging` deploys nothing, so merging there doesn't need it.
- **Shared stacks:** `crm-network`, `crm-database`, `crm-compute`, `crm-security`, `crm-iam`, `crm-frontend` and `crm-mock-core-banking`. Changes to their templates need a manual deploy.
- **First deploys.** The workflow only updates stacks that exist.

## CI

GitHub Actions runs CI on pull requests targeting `main` or `staging`, and pushes to either. It installs all npm workspaces, runs their tests, validates the CloudFormation templates, and builds the frontend. Changes to `shared/` run every package's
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
for dir in user-service client-service transaction-service documents-service interaction-service scoring-service frontend documents-service/lambdas/extraction transaction-service/lambdas/ingestion scoring-service/lambdas/scoring; do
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
| `scoring-service/lambdas/scoring/.env` (crm-scoring) | `STUB_ASSIGNED_AGENT_ID` (your userId, shown under your name in the app); `COGNITO_TOKEN_URL` and `SERVICE_CLIENT_SECRET_JSON`, the same as `scoring-service/.env` |
| `interaction-service/.env` | `COGNITO_SERVICE_CLIENT_IDS` must include the scoring service's client id (`clientId` in its `SERVICE_CLIENT_SECRET_JSON`), or crm-scoring cannot create churn tasks (403) |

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
    -f scoring-service/migrations/003_follow_up_task.sql \
    -f scoring-service/migrations/004_risk_action.sql
)
```
Scoring database already migrated up to `003`? Apply only the new file:
```sh
PGPASSWORD=localdev psql -h 127.0.0.1 -p 5432 -U scoring_svc -d postgres -v ON_ERROR_STOP=1 \
  -f scoring-service/migrations/004_risk_action.sql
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

#### 6. Generate churn scores and tasks (crm-scoring)
Churn scores and churn tasks are written by the crm-scoring Lambda, not by the services above, so the Churn Risk page and the churn tasks stay empty until it runs. Locally, with every service running (step 5):

1. Give the mock bank's clients to your agent and set up `scoring-service/lambdas/scoring/.env`: see [Local run](scoring-service/lambdas/scoring/README.md#local-run).
   Already had this `.env` before this change? The copy step above skips existing files, so update it by hand: `DB_PORT=5432`, `TASK_MODE=api`, `STUB_ASSIGNED_AGENT_ID`, and the service-to-service settings (`INTERACTION_SERVICE_URL`, `COGNITO_TOKEN_URL`, `COGNITO_SERVICE_SCOPE`, `SERVICE_CLIENT_SECRET_ARN`, `SERVICE_CLIENT_SECRET_JSON`) from `.env.example`.
2. Run one scoring run:
   ```sh
   npm run run-local --workspace crm-scoring
   ```
3. Sign in as that agent. Churn Risk shows the scores, and Tasks lists a System task, "Churn Risk Task", for each High-risk client. An Admin sees the run under Audit Trail → Scoring.

Each run is a new run; the latest score per client is shown. A client keeps one open churn task, so running again does not duplicate tasks.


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
