# CRM Frontend

<<<<<<< HEAD
This is the React/Vite frontend for Scrooge Global Bank CRM. Login, session refresh, logout and the **Admin Management** and **Agent Management** screens use the real user-service API. The dashboard and other screens still use the Figma prototype store.

## User management

`src/ManagedUsersPage.jsx` provides the shared listing, invitation and detail screens in plain JavaScript with JSX. `src/AdminsPage.jsx` selects the account type, and `src/pages.tsx` exports both pages for existing navigation. Root Admin manages Admins. All Admins, including Root Admin, can list and view all Agents; only the ordinary Admin who created an Agent can edit or disable it. These screens use API records directly, not prototype users.

- Lists managed users with server-side status filtering and pagination (20 per page).
- Creates Admins or Agents with Cognito invitations, showing success only after the API confirms creation. Email delivery itself is not guaranteed by the API response.
- Preserves each submitted payload and idempotency key in tab session storage, scoped to the signed-in manager and account type. An interrupted response can be retried with the same key after reauthentication or a reload. Known pending jobs are polled every five seconds, up to 12 times before requiring a manual check. Closing the tab clears this recovery record, so check the directory before submitting the same account again.
- Updates first/last name only and requires a reason for disabling. API errors remain visible and do not produce optimistic success notices.
- Omits prototype-only delete, enable, reset-email and resend-invitation controls. Self-service password recovery remains available through Cognito's sign-in flow.

Creation tracking lives in `src/api/admin-creation.js`; HTTP calls and session tokens live in `src/api/users.js`. Tokens are never saved in session storage. PostgreSQL stores authoritative users and audit entries; the prototype Audit Trail screen is not yet connected to those entries.

Verify from the repository root:

```bash
node --test frontend/tests/*.test.js
npx --no-install tsc --noEmit -p frontend/tsconfig.json
npm run build --workspace frontend
```

For a live check, start user-service and frontend, sign in at `http://localhost:5173` as Root Admin, then open Admin Management. Create an Admin using an email you control and confirm its invitation. Sign in as that Admin and create an Agent through Agent Management. Confirm both records persist after refreshing their lists, name edits save, and disabling requires a reason. An Admin can view another Admin’s Agents, but cannot edit or disable them. Verify pending creation/retries, duplicate-email errors and pagination in development. Automated tests use simulated API responses; a real invitation flow must still be checked.
=======
This is the React/Vite frontend for Scrooge Global Bank CRM. The current screens retain the Figma export's mock store while backend services are being implemented.
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1

## Local development

Run these commands from the repository root:

```powershell
npm install
npm run dev --workspace frontend
```

Create a local `frontend/.env` from `.env.example` when connecting to backend services. Only public `VITE_` values belong in this file.

## Production build

```powershell
npm run build --workspace frontend
npm run preview --workspace frontend
```

The production files are generated in `frontend/dist/`.

## AWS deployment

Deploy the infrastructure from the repository root after AWS credentials and the target region are configured:

```powershell
aws cloudformation deploy `
  --template-file infrastructure/frontend.yaml `
  --stack-name crm-frontend `
  --region ap-southeast-1
```

Get the stack outputs, build the app, upload the files, and invalidate the CloudFront shell:

```powershell
aws cloudformation describe-stacks --stack-name crm-frontend --query "Stacks[0].Outputs"
npm run build --workspace frontend
aws s3 sync frontend/dist s3://<frontend-bucket-name> --delete
aws cloudfront create-invalidation --distribution-id <distribution-id> --paths /index.html
```

The S3 bucket is private. CloudFront reads it through Origin Access Control. The CloudFormation stack also maps 403 and 404 responses to `index.html` so client-side routes survive a browser refresh.
<<<<<<< HEAD

## Client visibility (10 October permission update)

Agents see only clients whose immutable `createdBy` matches their signed-in user ID. Assignment (`agentId`) no longer grants visibility. Manual and document-assisted creation both stamp the signed-in creator; updates cannot change it. The shared view also filters related accounts, transactions, documents, risk, tasks, goals and summaries. Admin client visibility remains unchanged.

Prototype data is preserved across reloads. Legacy saved clients without a recorded creator are hidden from Agents; do not infer their original creator from their current assignment. Admins can still view them.

This is a UI rule for browser-stored prototype client data, not server-side isolation. No client-service backend exists in this repo yet. Its API must set `created_by` from the verified caller, preserve it across reassignment, and enforce this filter on every client/detail/related-record endpoint before real client data is used. The user-service's all-Agent read rule and creator-only edit/disable rule are enforced by the backend now.
=======
>>>>>>> c2e5d51c82664822fa6f4f71dff0bf30d29530a1
