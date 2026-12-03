#!/usr/bin/env bash
set -euo pipefail
extra_args=()
if [[ "${3:-}" == "--skip-aws-identity" ]]; then
  extra_args+=(--skip-aws-identity)
elif [[ -n "${3:-}" ]]; then
  echo "Unknown optional verification mode: ${3}" >&2
  exit 2
fi
python infra/scripts/verify_environment.py \
  --environment dev --gcp-project-id "${GCP_PROJECT_ID:?}" --aws-account-id "${AWS_ACCOUNT_ID:?}" \
  --gcp-state-bucket "${GCP_STATE_BUCKET:?}" --gcp-state-prefix attendance/dev/gcp \
  --aws-state-bucket "${AWS_STATE_BUCKET:?}" --aws-state-key attendance/dev/aws-eventbridge.tfstate \
  --expected-gcp-state-bucket "${GCP_STATE_BUCKET:?}" --expected-aws-state-bucket "${AWS_STATE_BUCKET:?}" \
  --gcp-tfvars "${1:?GCP tfvars path required}" --aws-tfvars "${2:?AWS tfvars path required}" \
  "${extra_args[@]}"
