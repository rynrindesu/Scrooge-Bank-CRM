# IDT-113: user-service deployment handoff

The current deployment instructions are in [the services deployment guide](README.md).
Use that guide and `user-service-deploy.py` with `user-service.yaml`.

The original 13 October handoff was prepared before shared compute exports were
available. Its repository/Cognito parameter overrides are superseded by the
current template's `!ImportValue` references. Images still use a full Git commit
SHA, and deployments still target `crm-user-service` through `crm-cfn-deploy`.
The application audit route is now `/api/users/audit-logs`, covered by the existing
`/api/users*` listener rule. The legacy `/api/user-audit` route has been removed.
Live Audit Trail acceptance still requires deployment of the matching API and frontend.

The current template preserves the runtime credential restriction and the KMS
conditions limiting decrypt to the users secret through Secrets Manager. It
retains separate runtime/migration credentials and creates no shared network,
listener rule, target group, ECR repository or Cognito pool.

Database setup and bootstrap evidence remain in the [Aurora setup record](../users-aurora-setup.md).
Do not rerun bootstrap or migrations merely to deploy the API. Root Admin's
interactive password/MFA setup and live authentication remain acceptance checks.
Build the frontend with `VITE_API_URL=https://api.itsag3t1.com` and ensure its
`/auth/callback` path serves the application.

The optional recovery pipeline now connects through `RecoveryAuditStackName` and
queue exports, with queue-scoped permissions declared by the service template;
see the current guide and [recovery handoff](../../user-service/RECOVERY-AUDIT.md).
A service deployment alone does not activate that pipeline.

Historical local validation on 13 October passed 94 shared/user-service tests,
CloudFormation lint and an x86 container check with stubbed database/identity
calls. No release image push or service deployment was performed by that earlier
preparation. See the current guide for the newer infrastructure checks and
remaining live acceptance requirements.
