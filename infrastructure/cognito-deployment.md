# Cognito development deployment

Deployed through CloudFormation on 9 October 2026 (Singapore).

| Setting | Value |
|---|---|
| AWS account | `351854075744` |
| Region | `ap-southeast-1` |
| Local CLI profile | `cs301` (`CRM-Darren`) |
| Stack | `crm-cognito-dev` |
| Stack status at verification | `CREATE_COMPLETE` |
| User pool | `ap-southeast-1_XPWHR6q7d` |
| Web client | `4qndkbu8shob3nrt4vuf7pvq35` |
| Domain | `https://crm-g3t1-dev-351854075744.auth.ap-southeast-1.amazoncognito.com` |
| Callback | `http://localhost:5173/auth/callback` |
| Logout redirect | `http://localhost:5173/` |
| CreateTaskPolicy parameter | `false` |

AWS verification confirmed required software-token/TOTP MFA, authorization-code OAuth, 15-minute access tokens, no self-sign-up, and the `RootAdmin`, `Admin`, and `Agent` groups. The matching identifiers, region, redirects and profile were saved in `user-service/.env`; other settings were preserved. This file contains only non-secret identifiers.

<<<<<<< HEAD
=======
## Template corrections

The first deployment rolled back. Its resources were deleted before the successful retry.

1. The original app client excluded a pool-required email attribute from its write permissions. Cognito rejects that combination. Email is now optional in the pool schema but still required by the user-service creation validation. The web client retains write access only to `nickname`, so it cannot change the managed email. See [AWS app-client attribute permission rules](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-client-apps.html).
2. `CRM-Darren` lacks `iam:CreatePolicy`. The template now has a `CreateTaskPolicy` parameter, deployed as `false`. No IAM permissions were granted or bypassed. The future ECS managed policy remains defined in the template, behind a condition; its output is also conditional.

>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
## Deployment command for this local-development configuration

Run from the repo root. Keep the parameter false when using the current profile:

```bash
aws cloudformation deploy \
  --profile cs301 \
  --region ap-southeast-1 \
  --template-file infrastructure/cognito.yaml \
  --stack-name crm-cognito-dev \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    Environment=dev \
    DomainPrefix=crm-g3t1-dev-351854075744 \
    CallbackUrl=http://localhost:5173/auth/callback \
    LogoutUrl=http://localhost:5173/ \
<<<<<<< HEAD
    SignInUrl=http://localhost:5173/ \
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
    CreateTaskPolicy=false
```

For ECS deployment, an infrastructure owner with the required IAM permissions should update this same stack with `CreateTaskPolicy=true`, using their authorized profile and preserving the other parameters. They can then attach the resulting `UserServicePolicyArn` to the ECS task role. Do not create a second user pool for that step.

<<<<<<< HEAD
## Invitation link update — prepared, not deployed

The template now includes a `SignInUrl` parameter and an HTML invitation with a clickable CRM entry link, temporary credentials, and password/TOTP setup instructions. On 9 October a CloudFormation change set was prepared and reviewed: it modifies only `UserPool.AdminCreateUserConfig`, without replacement. Execution was not approved, so the live email template has not been updated by this change.

Deploy the template with the command above to apply it. Existing emails will not change and deployment does not resend invitations.

For local testing the link is `http://localhost:5173/`; it must be opened on a computer running the local frontend and backend. Before inviting remote teammates, configure a reachable frontend and backend, and update `SignInUrl`, `CallbackUrl`, `LogoutUrl`, and the corresponding service settings together. Link to the CRM entry page, not directly to the OAuth callback or Cognito signup page: the CRM starts the required PKCE/state flow, and public self-signup is disabled.
=======
## Remaining work

This step created infrastructure only. No CRM user accounts were created, database migrations run, or application service started. After the local database is ready, bootstrap Root Admin using the service script, then test first login, password change and TOTP enrollment. The frontend callback route/API wiring must also be implemented before browser login works end to end.

CloudFormation reports the deployment healthy; actual authentication with a user has not yet been tested.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
