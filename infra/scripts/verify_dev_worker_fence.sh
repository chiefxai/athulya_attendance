#!/usr/bin/env bash
# Verify the deployed IAM fence without credentials or a valid worker trigger.
set -euo pipefail
project="${1:?project}"
region="${2:?region}"
gateway="${3:?gateway hostname}"
test "$project" = chief-voice-515315
test "$region" = asia-south1
[[ "$gateway" == attendance-dev-gateway-*.gateway.dev ]]
member="serviceAccount:attendance-dev-api-gateway@$project.iam.gserviceaccount.com"
gcloud run services get-iam-policy attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e --arg member "$member" 'all(.bindings[]?; .role != "roles/run.invoker" or all(.members[]; . != $member and . != "allUsers" and . != "allAuthenticatedUsers"))' >/dev/null
gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e '(.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] // "false") != "true"' >/dev/null
worker="$(gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format='value(status.url)')"
[[ "$worker" == https://attendance-dev-worker-*.run.app ]]
# AWS's deployed bridge contract calls this gateway endpoint. Use a deliberately
# invalid token: the legacy handler would respond 401 if the gateway reached it.
# Require IAM rejection (403), not the handler's 401/404. No job can be enqueued.
for origin in "https://$gateway" "$worker"; do
  for attempt in 1 2 3; do
    status="$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' \
      -X POST -H 'Content-Type: application/json' \
      -H 'x-eventbridge-token: Bearer invalid-cutover-fence-probe' \
      --data '{}' "$origin/api/call-service/internal/worker/tick")"
    test "$status" = 403 || { echo "Worker fence probe expected 403; received $status" >&2; exit 1; }
  done
done
curl --fail --silent --show-error --max-time 30 "https://$gateway/health-check" >/dev/null
echo "Dev gateway worker grant absent; gateway and direct worker fence probes passed; API health passed."
