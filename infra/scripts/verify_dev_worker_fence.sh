#!/usr/bin/env bash
# Verify actual gateway identity, effective IAM denial and independent HTTP probes.
set -euo pipefail
project="${1:?project}"
region="${2:?region}"
gateway="${3:?gateway hostname}"
gateway_region="${4:?gateway region}"
test "$project" = chief-voice-515315
test "$region" = asia-south1
[[ "$gateway" == attendance-dev-gateway-*.gateway.dev ]]
principal="attendance-dev-api-gateway@$project.iam.gserviceaccount.com"
member="serviceAccount:$principal"
resource="//run.googleapis.com/projects/$project/locations/$region/services/attendance-dev-worker"
# Confirm the actual deployed gateway config uses the expected backend identity.
config="$(gcloud api-gateway gateways describe attendance-dev-gateway --project "$project" --location "$gateway_region" --format=json | jq -er --arg host "$gateway" 'select(.defaultHostname==$host and .state=="ACTIVE") | .apiConfig')"
[[ "$config" == projects/*/locations/global/apis/attendance-dev-call-api/configs/attendance-dev-* ]]
gcloud api-gateway api-configs describe "${config##*/}" --api=attendance-dev-call-api --project "$project" --format=json |
  jq -e --arg principal "$principal" ' .state=="ACTIVE" and .gatewayConfig.backendConfig.googleServiceAccount==$principal ' >/dev/null
gcloud run services get-iam-policy attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e --arg member "$member" 'all(.bindings[]?; .role != "roles/run.invoker" or all(.members[]; . != $member and . != "allUsers" and . != "allAuthenticatedUsers"))' >/dev/null
gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e '(.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] // "false") != "true"' >/dev/null
worker="$(gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format='value(status.url)')"
[[ "$worker" == https://attendance-dev-worker-*.run.app ]]
# A 401 alone does NOT prove isolation. Require effective IAM denial on the
# real gateway principal, including inherited allow policies. Fail on unknown
# or incomplete evidence, without enabling APIs or granting permissions.
if ! gcloud policy-intelligence troubleshoot-policy iam "$resource" \
  --principal-email="$principal" --permission=run.routes.invoke --project="$project" --quiet --format=json |
  jq -e --arg resource "$resource" --arg principal "$principal" '
    .accessTuple.fullResourceName==$resource and .accessTuple.principal==$principal and
    .accessTuple.permission=="run.routes.invoke" and
    .allowPolicyExplanation.allowAccessState=="ALLOW_ACCESS_STATE_NOT_GRANTED" and
    .overallAccessState=="CANNOT_ACCESS"
  ' >/dev/null; then
  echo "Effective IAM denial not proven by CI. Check Policy Troubleshooter read access; do not bypass." >&2
  exit 1
fi
echo "Effective IAM: deployed gateway principal CANNOT_ACCESS worker (run.routes.invoke)."
# Independently probe both paths. No real trigger token is used. The gateway
# can return 401 or 403, but only after IAM has independently proven denial.
failed=0
for origin in "https://$gateway" "$worker"; do
  label=direct-worker
  if [[ "$origin" == "https://$gateway" ]]; then label=gateway; fi
  for attempt in 1 2 3; do
    if ! status="$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' \
      -X POST -H 'Content-Type: application/json' \
      -H 'x-eventbridge-token: Bearer invalid-cutover-fence-probe' \
      --data '{}' "$origin/api/call-service/internal/worker/tick")"; then
      echo "$label fence probe transport failure" >&2; failed=1; continue
    fi
    echo "$label fence probe $attempt: HTTP $status"
    case "$status" in 401|403) ;; *) failed=1 ;; esac
  done
done
# A direct unauthenticated health request must be rejected too; this avoids
# relying only on the legacy handler rejecting invalid application credentials.
if ! status="$(curl --silent --show-error --max-time 30 --output /dev/null --write-out '%{http_code}' "$worker/health-check")"; then
  failed=1
else
  echo "Direct unauthenticated worker health probe: HTTP $status"
  case "$status" in 401|403) ;; *) failed=1 ;; esac
fi
test "$failed" = 0 || { echo "Worker fence HTTP verification failed" >&2; exit 1; }
curl --fail --silent --show-error --max-time 30 "https://$gateway/health-check" >/dev/null
echo "Dev worker IAM isolation and independent HTTP checks passed; API health passed."
