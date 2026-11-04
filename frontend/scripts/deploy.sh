#!/usr/bin/env bash
set -euo pipefail

STACK_NAME="${STACK_NAME:-crm-frontend}"
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRONTEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${FRONTEND_DIR}/.." && pwd)"

cd "${REPO_ROOT}"
npm run build --workspace frontend

BUCKET="$(aws cloudformation describe-stacks \
  --stack-name "${STACK_NAME}" \
  --region "${AWS_REGION}" \
  --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" \
  --output text)"
DIST_ID="$(aws cloudformation describe-stacks \
  --stack-name "${STACK_NAME}" \
  --region "${AWS_REGION}" \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionId'].OutputValue" \
  --output text)"

if [[ -z "${BUCKET}" || "${BUCKET}" == "None" ]]; then
  echo "Could not read BucketName from stack ${STACK_NAME}." >&2
  exit 1
fi
if [[ -z "${DIST_ID}" || "${DIST_ID}" == "None" ]]; then
  echo "Could not read DistributionId from stack ${STACK_NAME}." >&2
  exit 1
fi

# Old assets are deleted last, so a page already open never asks for a file that has gone.
aws s3 sync "${FRONTEND_DIR}/dist/" "s3://${BUCKET}/" \
  --exclude index.html \
  --cache-control "public,max-age=31536000,immutable"
aws s3 cp "${FRONTEND_DIR}/dist/index.html" "s3://${BUCKET}/index.html" \
  --cache-control "no-cache"
# Only here: Git Bash would otherwise rewrite /index.html into a Windows path.
MSYS_NO_PATHCONV=1 aws cloudfront create-invalidation \
  --distribution-id "${DIST_ID}" \
  --paths "/index.html"
aws s3 sync "${FRONTEND_DIR}/dist/" "s3://${BUCKET}/" --delete --exclude index.html

echo "Deployed ${FRONTEND_DIR} to s3://${BUCKET} via CloudFront ${DIST_ID}."
