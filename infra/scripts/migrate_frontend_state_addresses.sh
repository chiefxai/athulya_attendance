#!/usr/bin/env bash
# Run only after environment/state identity verification and while holding the
# environment's existing GitHub Actions Terraform concurrency lock.
# These moves change Terraform addresses only, not Google Cloud resources.
set -euo pipefail
error_file="$(mktemp)"
trap 'rm -f "$error_file"' EXIT
if ! state="$(terraform -chdir=infra/gcp state list 2>"$error_file")"; then
  if grep -qi 'No state file was found' "$error_file"; then
    echo "No existing GCP state; no frontend addresses to migrate."
    exit 0
  fi
  cat "$error_file" >&2
  exit 1
fi
for address in google_cloud_run_v2_service.frontend google_cloud_run_v2_service_iam_member.frontend_public; do
  indexed="$address[0]"
  if grep -Fxq "$address" <<< "$state"; then
    if grep -Fxq "$indexed" <<< "$state"; then
      echo "Both legacy and indexed frontend addresses exist; refusing ambiguous state migration." >&2
      exit 1
    fi
    terraform -chdir=infra/gcp state mv -lock-timeout=10m "$address" "$indexed"
  fi
done
