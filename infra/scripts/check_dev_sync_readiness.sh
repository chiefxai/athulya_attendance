#!/usr/bin/env bash
# Read-only checks for the exact business scheduler transition.
set -euo pipefail
project=${1:?}; region=${2:?}; expected=${3:?}
[[ "$project" == chief-voice-515315 && "$region" == asia-south1 && "$expected" =~ ^(PAUSED|ENABLED)$ ]]
for q in attendance-dev-native-verify attendance-dev-native-jobs attendance-dev-sarvam-call-dispatch; do
  test "$(gcloud tasks queues describe "$q" --project "$project" --location "$region" --format='value(state)')" = RUNNING
done
for name in attendance-dev-import-worker attendance-dev-native-reconcile attendance-dev-native-retention; do
  test "$(gcloud scheduler jobs describe "$name" --project "$project" --location "$region" --format='value(state)')" = PAUSED
done
policy="$(gcloud compute os-config os-policy-assignments describe attendance-dev-outbox-listener --project "$project" --location "$region-a" --format=json)"
revision="$(jq -er 'select(.rolloutState=="SUCCEEDED" and .deleted!=true)|.revisionId' <<< "$policy")"
gcloud compute os-config os-policy-assignment-reports describe attendance-dev-outbox-listener --instance attendance-dev-postgres --project "$project" --location "$region-a" --format=json |
  jq -e --arg revision "$revision" '(.osPolicyAssignment|endswith("/osPolicyAssignments/attendance-dev-outbox-listener@"+$revision)) and (.osPolicyCompliances|length==1) and .osPolicyCompliances[0].osPolicyId=="native-outbox-listener" and .osPolicyCompliances[0].complianceState=="COMPLIANT"' >/dev/null
fn="$(gcloud functions describe attendance-dev-athulya-schedule-sync --gen2 --project "$project" --region "$region" --format=json)"
uri="$(jq -er 'select(.state=="ACTIVE" and .serviceConfig.allTrafficOnLatestRevision==true and .serviceConfig.environmentVariables.NATIVE_TASKS_ENABLED=="true")|.serviceConfig.uri' <<< "$fn")"
gcloud scheduler jobs describe attendance-dev-athulya-twice-daily-sync --project "$project" --location "$region" --format=json |
  jq -e --arg expected "$expected" --arg uri "$uri" --arg project "$project" '
    .state==$expected and .schedule=="0 */12 * * *" and .timeZone=="Asia/Kolkata" and
    .httpTarget.httpMethod=="POST" and .httpTarget.uri==$uri and .httpTarget.oidcToken.audience==$uri and
    (.httpTarget.oidcToken.serviceAccountEmail|endswith("@"+$project+".iam.gserviceaccount.com"))' >/dev/null
echo "Sync readiness verified: three queues running, three other schedulers paused, Athulya $expected."
