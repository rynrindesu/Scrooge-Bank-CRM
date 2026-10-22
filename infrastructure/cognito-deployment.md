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
    SignInUrl=http://localhost:5173/ \
    CreateTaskPolicy=false
```

For the IDT-113 ECS deployment, keep `CreateTaskPolicy=false` on the existing
`crm-cognito-dev` stack. `infrastructure/services/user-service.yaml` creates
the bounded task role and its required Cognito permissions, so this deployment
does not need the optional Cognito managed policy. Coordinate the deployed
callback, logout and invitation URLs separately, preserving the existing pool
and other settings. See [the deployment handoff](services/user-service.md).

## Invitation link update — prepared, not deployed

The template now includes a `SignInUrl` parameter and an HTML invitation with a clickable CRM entry link, temporary credentials, and password/TOTP setup instructions. On 9 October a CloudFormation change set was prepared and reviewed: it modifies only `UserPool.AdminCreateUserConfig`, without replacement. Execution was not approved, so the live email template has not been updated by this change.

Deploy the template with the command above to apply it. Existing emails will not change and deployment does not resend invitations.

For local testing the link is `http://localhost:5173/`; it must be opened on a computer running the local frontend and backend. Before inviting remote teammates, configure a reachable frontend and backend, and update `SignInUrl`, `CallbackUrl`, `LogoutUrl`, and the corresponding service settings together. Link to the CRM entry page, not directly to the OAuth callback or Cognito signup page: the CRM starts the required PKCE/state flow, and public self-signup is disabled.
