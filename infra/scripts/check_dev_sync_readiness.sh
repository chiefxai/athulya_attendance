#!/usr/bin/env bash
# Read-only checks for the exact business scheduler transition.
set -Eeuo pipefail
stage=identity
trap 'printf "Sync readiness failed during: %s\n" "$stage" >&2' ERR
project=${1:?}; region=${2:?}; expected=${3:?}
[[ "$project" == chief-voice-515315 && "$region" == asia-south1 && "$expected" =~ ^(PAUSED|ENABLED)$ ]]
for q in attendance-dev-native-verify attendance-dev-native-jobs attendance-dev-sarvam-call-dispatch; do
  stage="queue state: $q"
  state="$(gcloud tasks queues describe "$q" --project "$project" --location "$region" --format='value(state)')"
  printf '%s: %s (expected RUNNING)\n' "$q" "$state"
  test "$state" = RUNNING
done
for name in attendance-dev-import-worker attendance-dev-native-reconcile attendance-dev-native-retention; do
  stage="scheduler state: $name"
  state="$(gcloud scheduler jobs describe "$name" --project "$project" --location "$region" --format='value(state)')"
  printf '%s: %s (expected PAUSED)\n' "$name" "$state"
  test "$state" = PAUSED
done
stage="listener policy rollout"
policy="$(gcloud compute os-config os-policy-assignments describe attendance-dev-outbox-listener --project "$project" --location "$region-a" --format=json)"
revision="$(jq -er 'select(.rolloutState=="SUCCEEDED" and .deleted!=true)|.revisionId' <<< "$policy")"
stage="listener policy compliance"
gcloud compute os-config os-policy-assignment-reports describe attendance-dev-outbox-listener --instance attendance-dev-postgres --project "$project" --location "$region-a" --format=json |
  jq -e --arg revision "$revision" '(.osPolicyAssignment|endswith("/osPolicyAssignments/attendance-dev-outbox-listener@"+$revision)) and (.osPolicyCompliances|length==1) and .osPolicyCompliances[0].osPolicyId=="native-outbox-listener" and .osPolicyCompliances[0].complianceState=="COMPLIANT"' >/dev/null
echo "Listener current policy revision compliant."
stage="native sync function readiness"
fn="$(gcloud functions describe attendance-dev-athulya-schedule-sync --gen2 --project "$project" --region "$region" --format=json)"
uri="$(jq -er 'select(.state=="ACTIVE" and .serviceConfig.allTrafficOnLatestRevision==true and .serviceConfig.environmentVariables.NATIVE_TASKS_ENABLED=="true")|.serviceConfig.uri' <<< "$fn")"
echo "Native sync function ready."
stage="Athulya scheduler configuration"
gcloud scheduler jobs describe attendance-dev-athulya-twice-daily-sync --project "$project" --location "$region" --format=json |
  jq -e --arg expected "$expected" --arg uri "$uri" --arg project "$project" '
    {state_matches:(.state==$expected), cadence_matches:(.schedule=="0 */12 * * *"),
     timezone_matches:(.timeZone=="Asia/Kolkata"), method_matches:(.httpTarget.httpMethod=="POST"),
     target_matches:(.httpTarget.uri==$uri or .httpTarget.uri==($uri+"/")), audience_matches:(.httpTarget.oidcToken.audience==$uri),
     account_project_matches:((.httpTarget.oidcToken.serviceAccountEmail // "")|endswith("@"+$project+".iam.gserviceaccount.com"))}' |
  jq -e '., (all(.[]; .==true))'
echo "Sync readiness verified: three queues running, three other schedulers paused, Athulya $expected."
