# CRM Frontend

This is the React/Vite frontend for Scrooge Global Bank CRM. The current screens retain the Figma export's mock store while backend services are being implemented.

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
