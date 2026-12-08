#!/usr/bin/env bash
# Read-only checks; print only fixed resource names and whitelisted states.
set -euo pipefail
project=${1:?project required}
region=${2:?region required}
[[ "$project" == chief-voice-515315 && "$region" == asia-south1 ]] || { echo "Wrong Dev identity" >&2; exit 1; }
failed=0
check_paused() {
  local kind="$1" name="$2" state
  if [[ "$kind" == queue ]]; then
    if ! state=$(gcloud tasks queues describe "$name" --project "$project" --location "$region" --format='value(state)'); then
      echo "ERROR: cannot describe queue $name" >&2
      failed=1
      return
    fi
  else
    if ! state=$(gcloud scheduler jobs describe "$name" --project "$project" --location "$region" --format='value(state)'); then
      echo "ERROR: cannot describe scheduler $name" >&2
      failed=1
      return
    fi
  fi
  case "$state" in PAUSED|RUNNING|ENABLED|DISABLED|DELETED|STATE_UNSPECIFIED|UPDATE_FAILED) ;; *) state=UNKNOWN ;; esac
  printf '%s %s: %s (required PAUSED)\n' "$kind" "$name" "$state"
  if [[ "$state" != PAUSED ]]; then failed=1; fi
}
for q in attendance-dev-sarvam-call-dispatch attendance-dev-native-jobs attendance-dev-native-verify; do
  check_paused queue "$q"
done
for name in attendance-dev-import-worker attendance-dev-athulya-twice-daily-sync attendance-dev-native-reconcile attendance-dev-native-retention; do
  check_paused scheduler "$name"
done
# Do not print full instance JSON (metadata can contain sensitive data).
if vm=$(gcloud compute instances describe attendance-dev-postgres --project "$project" --zone "$region-a" --format='json(status,deletionProtection)'); then
  status=$(jq -r '.status // "UNKNOWN"' <<< "$vm")
  case "$status" in RUNNING|TERMINATED|STOPPING|PROVISIONING|STAGING|SUSPENDED|SUSPENDING|REPAIRING) ;; *) status=UNKNOWN ;; esac
  protection=$(jq -r 'if .deletionProtection == true then "true" else "false" end' <<< "$vm")
  printf 'VM attendance-dev-postgres: %s, deletion protection: %s\n' "$status" "$protection"
  if [[ "$status" != RUNNING || "$protection" != true ]]; then failed=1; fi
else
  echo "ERROR: cannot describe Dev database VM" >&2
  failed=1
fi
if [[ "$failed" != 0 ]]; then
  echo "Listener preparation blocked: correct the failed live prerequisite separately; no infrastructure was modified." >&2
  exit 1
fi
echo "Read-only listener preparation prerequisites passed."
