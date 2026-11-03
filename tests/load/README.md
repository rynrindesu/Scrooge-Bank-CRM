# Load and security tests

Tools for the presentation and report evidence: load tests at the required workload, and OWASP ZAP scans before and after fixes.

**Workload (report brief, Load Testing):** 100 concurrent agents and 5 concurrent admins, 1 second ramp-up, 3 loops. At least 10,000 clients (100 per agent), 3 accounts per client and 50 transactions per account, so at least 1,500,000 transactions.

**What the plan does (the proposal's ASRs):**

| Users | Requests |
|---|---|
| Admins (UC-01) | Create an Agent, then list users, clients and transactions, and read a snapshot |
| Agents (UC-02) | Create a client with an NRIC file, open an account, then list clients, and read a snapshot, transactions, accounts and tasks |

## Before you start

- Run everything from the repo root, after `npm install` at the root, with Docker running and AWS credentials set.
- The seeded data **stays in Aurora**. Clients and accounts can't be deleted, and audit rows can't be changed. Seeded clients will appear in Admin lists, so plan demos around it, and only seed once.
- All data is fictional. Emails use `@example.invalid`, so Cognito never sends mail.
- `tests/load/.local/` holds passwords, TOTP secrets and tokens. Git ignores it. Never share it.

## 1. Open the temporary access

Both of these must be undone when testing ends (step 6).

Allow scripted sign-in. Review the change set first, because `cognito.yaml` may contain other changes:

```powershell
aws cloudformation deploy --template-file infrastructure/cognito.yaml --stack-name crm-cognito-dev `
  --capabilities CAPABILITY_IAM --region ap-southeast-1 --no-execute-changeset `
  --parameter-overrides EnableLoadTestLogin=true
```

Exempt your IP from the WAF. Without this, one IP is blocked after 2000 requests in 5 minutes:

```powershell
$myIp = (Invoke-RestMethod https://checkip.amazonaws.com).Trim()
aws cloudformation deploy --template-file infrastructure/compute.yaml --stack-name crm-compute `
  --capabilities CAPABILITY_NAMED_IAM --region ap-southeast-1 `
  --role-arn arn:aws:iam::351854075744:role/crm-cfn-deploy `
  --parameter-overrides TestClientCidr="$myIp/32"
```

## 2. Seed the data

```powershell
node tests/load/seed-users.js   # 100 agents and 5 admins: Cognito, MFA and users.user
node tests/load/seed-data.js    # clients, accounts, interactions, goals, transactions
```

Both are safe to re-run after a failure. `seed-data.js` finishes by checking the row counts against the workload.

## 3. Run a load test

Tokens last 15 minutes, so get new ones before each run. Before measuring, send one request to wake Aurora, because it pauses after 15 minutes idle.

```powershell
node tests/load/get-tokens.js
$run = "improved-parallel"
docker run --rm -v "${PWD}/tests/load:/load" -w /load justb4/jmeter:5.5 `
  -n -t crm-load.jmx -l "results/$run.jtl" -e -o "results/$run"
```

Use a new `$run` name each time, because JMeter won't overwrite an existing report folder. Open `tests/load/results/<run>/index.html` for latency, throughput and errors per request. A snapshot with any `unavailable` section counts as an error, so a fast but incomplete response can't look like a good result. Check the error rate before comparing latency.

For a stress test, raise the load: `-Jagents=200 -Jloops=5`. Tokens are reused across threads, so more threads than users is fine.

**Each run creates real, permanent records.** One run at the required load adds 300 clients, 300 accounts and 300 S3 files, plus 15 Cognito users.

- **Add `-JcreateUsers=false` to repeat runs.** Each `POST /api/users` emails an invite, the pool uses Cognito's default sender with a low daily limit, and the addresses bounce. Use UC-01 only on the runs you report, and compare runs made with the same setting.
- A `202` from `POST /api/users` means the Cognito step is still pending. It passes the check, but look for it in `results/<run>/`, because hitting the email limit can show up this way.

## 4. Compare against a baseline

**Sequential vs parallel snapshot** (the required cache, parallel or pre-fetch evidence). No new image is needed, and the change uses a task definition update:

```powershell
$sha = (aws cloudformation describe-stacks --stack-name crm-interaction-service --region ap-southeast-1 `
  --query "Stacks[0].Parameters[?ParameterKey=='ImageTag'].ParameterValue" --output text)
aws cloudformation deploy --template-file infrastructure/interaction-service.yaml --stack-name crm-interaction-service `
  --capabilities CAPABILITY_IAM --region ap-southeast-1 `
  --role-arn arn:aws:iam::351854075744:role/crm-cfn-deploy `
  --parameter-overrides ImageTag=$sha SnapshotFetchMode=sequential
```

Run the test and name it `baseline-sequential`, then deploy with `SnapshotFetchMode=parallel` and run it again. Keep everything else the same, and run each side more than once. Aurora scaling and burstable CPU credits can shift results between runs.

**Auto-scaling on vs off:** deploy a service with `MaxTasks=2` for the baseline, because the minimum is 2 tasks. A run this short may finish before a third task starts, so use a longer stress test for this comparison, and record ECS task counts alongside it.

**Agent screens during a scoring run (UC-03):** this tests the ASR that agents are never slowed by scoring or Bedrock. Run the plan with no scoring running. Then start a run and repeat the plan straight away, with a new `$run` name:

```powershell
$queue = (aws cloudformation list-exports --region ap-southeast-1 --query "Exports[?Name=='crm-scoring-QueueUrl'].Value" --output text)
aws sqs send-message --region ap-southeast-1 --queue-url $queue --message-body '{\"type\":\"run\",\"triggeredBy\":\"Scheduled\"}'
```

Scoring 10,000 clients also uses the shared Aurora and calls Bedrock for High-risk clients, so it costs money and can affect the result. Run it once or twice.

Back up the numbers with CloudWatch ALB `TargetResponseTime` and Aurora Performance Insights screenshots.

## 5. Run the ZAP scans

The brief asks for scans through AWS protections and directly at the application. `$myIp` being exempt from the WAF gives the direct scan. For the scan through the WAF, redeploy `crm-compute` with `TestClientCidr=""` first.

Frontend, a passive baseline scan that doesn't need sign-in:

```powershell
docker run --rm -v "${PWD}/tests/security/zap/reports:/zap/wrk:rw" zaproxy/zap-stable `
  zap-baseline.py -t https://app.itsag3t1.com -r frontend-before.html
```

API, as one agent:

```powershell
node tests/load/get-tokens.js
docker run --rm -v "${PWD}/tests/security/zap:/zap/wrk:rw" --env-file tests/load/.local/zap.env `
  -e TARGET_URL=https://api.itsag3t1.com -e REPORT_NAME=api-before-direct zaproxy/zap-stable `
  zap.sh -cmd -autorun /zap/wrk/api-plan.yaml
```

The scan makes about 4,000 requests. Some are POSTs to create routes, sent with invalid bodies and no `Idempotency-Key`, so they should be rejected. Check agent 1's clients, interactions and goals for stray records afterwards.

Name reports `before` and `after`, plus `direct` or `waf`. Keep the before report from the first deployment, then fix the findings and scan again. Reports land in `tests/security/zap/reports/`, which git ignores. Read them before sharing them. Only attack systems your team owns.

## 6. Close the temporary access

```powershell
aws cloudformation deploy --template-file infrastructure/compute.yaml --stack-name crm-compute `
  --capabilities CAPABILITY_NAMED_IAM --region ap-southeast-1 `
  --role-arn arn:aws:iam::351854075744:role/crm-cfn-deploy --parameter-overrides TestClientCidr=""
aws cloudformation deploy --template-file infrastructure/cognito.yaml --stack-name crm-cognito-dev `
  --capabilities CAPABILITY_IAM --region ap-southeast-1 --parameter-overrides EnableLoadTestLogin=false
```

Disable the load-test users in the app if the system stays up after testing.

## Tests

```powershell
node --test tests/load/load-tools.test.js
```
