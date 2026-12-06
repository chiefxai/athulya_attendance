#!/usr/bin/env bash
# Dev only: retire the exact legacy frontend resources in dependency order.
# Run after identity verification and deletion-protection preparation under
# attendance-dev-terraform-state. Never re-create partially removed resources.
set -euo pipefail
vars="$1"
jq -e --arg project "$GCP_PROJECT_ID" '.environment == "dev" and .project_id == $project and .frontend_removal_stage == false' "$vars" >/dev/null
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
state="$(terraform -chdir=infra/gcp state list)"
if ! grep -Eq '^(google_compute_[a-z_]+\.frontend(_[a-z_]+)?|google_cloud_run_v2_service(_iam_member)?\.frontend(_public)?)(\[0\])?$' <<< "$state"; then
  echo "No legacy frontend resources remain."
  exit 0
fi
python infra/scripts/verify_vercel_frontend.py dev "$(jq -er .sarvam_gateway_origin "$vars")"
bash infra/scripts/migrate_frontend_state_addresses.sh

# Consumer before dependency. Each saved plan may delete ONLY the selected
# instance. Explicit order matters because count=0 can lose dependency edges.
while IFS='|' read -r resource suffix; do
  address="$resource[0]"
  state="$(terraform -chdir=infra/gcp state list)"
  if ! grep -Fxq "$address" <<< "$state"; then
    echo "Already absent: $address"
    continue
  fi
  echo "Retiring $address"
  terraform -chdir=infra/gcp plan -destroy -lock-timeout=10m -input=false \
    -var-file="$vars" -target="$address" -out="$work/retire.tfplan"
  terraform -chdir=infra/gcp show -json "$work/retire.tfplan" > "$work/retire.json"
  python infra/scripts/verify_frontend_retirement_plan.py "$work/retire.json" "$address" "$suffix" "$GCP_PROJECT_ID"
  terraform -chdir=infra/gcp apply -lock-timeout=10m -input=false -auto-approve "$work/retire.tfplan"
  state="$(terraform -chdir=infra/gcp state list)"
  if grep -Fxq "$address" <<< "$state"; then
    echo "Retirement did not remove $address from state; stopping." >&2
    exit 1
  fi
done <<'ORDER'
google_compute_global_forwarding_rule.frontend_https|https
google_compute_global_forwarding_rule.frontend_http|http
google_compute_target_https_proxy.frontend|https-proxy
google_compute_target_http_proxy.frontend_redirect|http-proxy
google_compute_url_map.frontend|map
google_compute_url_map.frontend_http_redirect|http-redirect
google_compute_managed_ssl_certificate.frontend|cert
google_compute_backend_service.frontend|backend
google_compute_region_network_endpoint_group.frontend|neg
google_compute_global_address.frontend|ip
google_cloud_run_v2_service_iam_member.frontend_public|
google_cloud_run_v2_service.frontend|
ORDER
echo "Ordered legacy Dev frontend retirement complete."
