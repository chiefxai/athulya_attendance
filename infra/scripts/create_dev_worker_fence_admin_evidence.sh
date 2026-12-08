#!/usr/bin/env bash
# Run manually as an authorized administrator in Cloud Shell. No mutations.
set -euo pipefail
project=chief-voice-515315
region=asia-south1
principal="attendance-dev-api-gateway@$project.iam.gserviceaccount.com"
resource="//run.googleapis.com/projects/$project/locations/$region/services/attendance-dev-worker"
project_etag="$(gcloud projects get-iam-policy "$project" --format="value(etag)")"
worker_etag="$(gcloud run services get-iam-policy attendance-dev-worker --project "$project" --region "$region" --format="value(etag)")"
config="$(gcloud api-gateway gateways describe attendance-dev-gateway --project "$project" --location="${1:-asia-northeast1}" --format="value(apiConfig)")"
test -n "$project_etag" && test -n "$worker_etag" && test -n "$config"
policy="$(gcloud policy-intelligence troubleshoot-policy iam "$resource" --principal-email="$principal" --permission=run.routes.invoke --project="$project" --quiet --format=json)"
jq -e --arg resource "$resource" --arg principal "$principal" '.accessTuple.fullResourceName==$resource and .accessTuple.principal==$principal and .accessTuple.permission=="run.routes.invoke" and .allowPolicyExplanation.allowAccessState=="ALLOW_ACCESS_STATE_NOT_GRANTED" and .overallAccessState=="CANNOT_ACCESS"' <<< "$policy" >/dev/null
test "$project_etag" = "$(gcloud projects get-iam-policy "$project" --format="value(etag)")"
test "$worker_etag" = "$(gcloud run services get-iam-policy attendance-dev-worker --project "$project" --region "$region" --format="value(etag)")"
test "$config" = "$(gcloud api-gateway gateways describe attendance-dev-gateway --project "$project" --location="${1:-asia-northeast1}" --format="value(apiConfig)")"
jq -nc --arg resource "$resource" --arg principal "$principal" --arg config "$config" --arg project_etag "$project_etag" --arg worker_etag "$worker_etag" --argjson checked "$(date +%s)" '{resource:$resource,principal:$principal,permission:"run.routes.invoke",allowAccessState:"ALLOW_ACCESS_STATE_NOT_GRANTED",overallAccessState:"CANNOT_ACCESS",gatewayConfig:$config,projectEtag:$project_etag,workerEtag:$worker_etag,checkedAt:$checked}'
