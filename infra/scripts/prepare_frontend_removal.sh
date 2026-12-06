#!/usr/bin/env bash
# Run after Dev state init and identity checks, under the existing Terraform lock group.
set -euo pipefail
vars="$1"
environment="$2"
[[ "$environment" == dev || "$environment" == prod ]]
jq -e --arg env "$environment" '.environment == $env and .frontend_removal_stage == false' "$vars" >/dev/null
state="$(terraform -chdir=infra/gcp state list)"
if ! grep -Eq '^google_cloud_run_v2_service\.frontend(\[0\])?$' <<< "$state"; then
  echo "No legacy Cloud Run frontend in selected state."
  exit 0
fi
gateway="$(jq -er .sarvam_gateway_origin "$vars")"
domain="$(jq -r '.vercel_prod_domain // ""' "$vars")"
python infra/scripts/verify_vercel_frontend.py "$environment" "$gateway" "$domain"
bash infra/scripts/migrate_frontend_state_addresses.sh
image="$(gcloud run services describe "attendance-$environment-frontend" --project "$GCP_PROJECT_ID" --region "$GCP_REGION" --format=json | jq -er '.template.containers[0].image // .spec.template.spec.containers[0].image')"
temp="$(mktemp)"
plan="$(mktemp)"
json="$(mktemp)"
trap 'rm -f "$temp" "$plan" "$json"' EXIT
# Preserve existing image and only disarm protection; the regular plan removes
# the service and related resources immediately afterwards.
jq --arg image "$image" '.frontend_image=$image | .frontend_removal_stage=true' "$vars" > "$temp"
# JSON input must have a .json suffix for Terraform to parse it.
mv "$temp" "$temp.json"
temp="$temp.json"
terraform -chdir=infra/gcp plan -lock-timeout=10m -input=false -var-file="$temp" -target=google_cloud_run_v2_service.frontend -target=google_cloud_run_v2_service_iam_member.frontend_public -out="$plan"
terraform -chdir=infra/gcp show -json "$plan" > "$json"
jq -e '[.resource_changes[]? | select(.change.actions != ["no-op"] and .change.actions != ["read"])] | all(.address == "google_cloud_run_v2_service.frontend[0]" and .change.actions == ["update"] and .change.after.deletion_protection == false)' "$json" >/dev/null
python infra/scripts/verify_plan_resources.py --plan-json "$json" --provider gcp --environment "$environment"
terraform -chdir=infra/gcp apply -lock-timeout=10m -input=false -auto-approve "$plan"
