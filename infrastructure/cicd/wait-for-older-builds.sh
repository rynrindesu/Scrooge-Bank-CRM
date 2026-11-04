#!/bin/sh
# Waits until no older running build of this project remains, so that merges deploy in order and a slow
# older build can't overwrite a newer one. A build still queued hasn't started, so it isn't waited for.
# The build's own timeout ends the wait if an older build hangs.
set -eu

project="${CODEBUILD_BUILD_ID%%:*}"

while :; do
  ids=$(aws codebuild list-builds-for-project --project-name "$project" --sort-order DESCENDING --no-paginate --query 'ids[]' --output text)
  # shellcheck disable=SC2086 # the IDs must split into separate arguments
  older=$(aws codebuild batch-get-builds --ids $ids --output text \
    --query "length(builds[?buildStatus=='IN_PROGRESS' && currentPhase!='QUEUED' && buildNumber<\`$CODEBUILD_BUILD_NUMBER\`])")
  if [ "$older" = "0" ]; then
    exit 0
  fi
  echo "Waiting for $older older build(s) of $project to finish"
  sleep "${WAIT_SECONDS:-30}"
done
