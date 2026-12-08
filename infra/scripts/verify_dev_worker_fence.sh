#!/usr/bin/env bash
# Verify actual gateway identity, effective IAM denial and independent HTTP probes.
set -Eeuo pipefail
stage="initial configuration"
trap 'echo "Worker fence failed during: $stage (line $LINENO)" >&2' ERR
fail() { echo "Worker fence failed during: $stage: $1" >&2; exit 1; }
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
stage="read deployed gateway"
gateway_json="$(gcloud api-gateway gateways describe attendance-dev-gateway --project "$project" --location "$gateway_region" --format=json)"
config="$(jq -er --arg host "$gateway" 'select(.defaultHostname==$host and .state=="ACTIVE") | .apiConfig' <<< "$gateway_json")" || fail "gateway hostname, ACTIVE state or config missing"
[[ "$config" == projects/$project/locations/global/apis/attendance-dev-call-api/configs/attendance-dev-* || "$config" == projects/10968317962/locations/global/apis/attendance-dev-call-api/configs/attendance-dev-* ]] || fail "unexpected active API config identity"
echo "Active Dev gateway and API config verified."
stage="read active API config backend identity"
config_json="$(gcloud api-gateway api-configs describe "${config##*/}" --api=attendance-dev-call-api --project "$project" --format=json)"
jq -e '.state=="ACTIVE"' <<< "$config_json" >/dev/null || fail "API config is not ACTIVE"
# Both Google API representations are documented. If both exist, check both.
accounts="$(jq -er '[.gatewayServiceAccount, .gatewayConfig.backendConfig.googleServiceAccount] | map(select(type=="string" and length>0)) | unique | if length>0 then .[] else error("backend service account missing") end' <<< "$config_json")" || fail "missing backend service account"
while IFS= read -r account; do
  # Google's actual gateway describe example also uses the IAM resource
  # format projects/-/serviceAccounts/EMAIL. Accept exact identities only.
  case "$account" in
    "$principal"|"projects/-/serviceAccounts/$principal"|"projects/$project/serviceAccounts/$principal"|"projects/10968317962/serviceAccounts/$principal") continue ;;
  esac
  if [[ "$account" =~ ^projects/(chief-voice-515315|10968317962)/accounts/([0-9]+)$ || "$account" =~ ^projects/(-|chief-voice-515315|10968317962)/serviceAccounts/([0-9]+)$ ]]; then
    observed_id="${BASH_REMATCH[2]}"
    expected_id="$(gcloud iam service-accounts describe "$principal" --project "$project" --format='value(uniqueId)')"
    [[ -n "$expected_id" && "$observed_id" == "$expected_id" ]] || fail "backend service account ID does not match"
  else
    # Identity is a public resource identifier, not a credential. Print only
    # syntactically valid service account resource names for troubleshooting.
    if [[ "$account" =~ ^(projects/[-a-zA-Z0-9]+/(accounts|serviceAccounts)/)?[-a-zA-Z0-9@._]+$ ]]; then
      echo "Observed gateway backend account: $account" >&2
    fi
    fail "backend service account does not match expected principal"
  fi
done <<< "$accounts"
echo "Active API config backend service account verified."
stage="worker service IAM policy"
gcloud run services get-iam-policy attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e --arg member "$member" 'all(.bindings[]?; .role != "roles/run.invoker" or all(.members[]; . != $member and . != "allUsers" and . != "allAuthenticatedUsers"))' >/dev/null
echo "Worker service IAM binding check passed."
stage="worker IAM enforcement"
gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format=json |
  jq -e '(.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] // "false") != "true"' >/dev/null
worker="$(gcloud run services describe attendance-dev-worker --project "$project" --region "$region" --format='value(status.url)')"
[[ "$worker" == https://attendance-dev-worker-*.run.app ]]
echo "Worker IAM enforcement and URL check passed."
stage="effective IAM Policy Troubleshooter"
# A 401 alone does NOT prove isolation. Require effective IAM denial on the
# real gateway principal, including inherited allow policies. Fail on unknown
# or incomplete evidence, without enabling APIs or granting permissions.
if ! policy_json="$(gcloud policy-intelligence troubleshoot-policy iam "$resource" \
  --principal-email="$principal" --permission=run.routes.invoke --project="$project" --quiet --format=json)"; then
  fail "Policy Troubleshooter command failed; check CI read permissions"
fi
jq -r '"Policy Troubleshooter states: allow=" + (.allowPolicyExplanation.allowAccessState // "missing") + ", overall=" + (.overallAccessState // "missing")' <<< "$policy_json"
if ! jq -e --arg resource "$resource" --arg principal "$principal" '
    .accessTuple.fullResourceName==$resource and .accessTuple.principal==$principal and
    .accessTuple.permission=="run.routes.invoke" and
    .allowPolicyExplanation.allowAccessState=="ALLOW_ACCESS_STATE_NOT_GRANTED" and
    .overallAccessState=="CANNOT_ACCESS"
  ' <<< "$policy_json" >/dev/null; then
  echo "Effective IAM denial not proven by CI. Check Policy Troubleshooter read access; do not bypass." >&2
  exit 1
fi
echo "Effective IAM: deployed gateway principal CANNOT_ACCESS worker (run.routes.invoke)."
# Independently probe both paths. No real trigger token is used. The gateway
# can return 401 or 403, but only after IAM has independently proven denial.
stage="independent HTTP probes"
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
stage="gateway API health"
curl --fail --silent --show-error --max-time 30 "https://$gateway/health-check" >/dev/null
echo "Dev worker IAM isolation and independent HTTP checks passed; API health passed."
