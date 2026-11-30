#!/usr/bin/env bash
set -euo pipefail
python infra/scripts/verify_environment.py \
  --environment prod --gcp-project-id "${GCP_PROJECT_ID:?}" --aws-account-id "${AWS_ACCOUNT_ID:?}" \
  --gcp-state-bucket "${GCP_STATE_BUCKET:?}" --gcp-state-prefix attendance/prod/gcp \
  --aws-state-bucket "${AWS_STATE_BUCKET:?}" --aws-state-key attendance/prod/aws-eventbridge.tfstate \
  --expected-gcp-state-bucket "${GCP_STATE_BUCKET:?}" --expected-aws-state-bucket "${AWS_STATE_BUCKET:?}" \
  --gcp-tfvars "${1:?GCP tfvars path required}" --aws-tfvars "${2:?AWS tfvars path required}"
