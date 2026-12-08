#!/usr/bin/env python3
"""Dev native cutover plan allowlist. Never emit Terraform values or secrets."""
import argparse
import hashlib
import json
import sys
from pathlib import Path
from verify_plan_resources import validate

PREPARE = {
    "google_cloud_tasks_queue.native_background",
    "google_cloud_tasks_queue_iam_member.native_publishers",
    "google_service_account_iam_member.native_publishers_attach_worker_identity",
}
RUNTIME = PREPARE | {
    "google_cloud_run_v2_service.api",
    "google_cloud_run_v2_service.worker",
    "google_cloud_run_v2_service.mock_athulya",
    "google_cloudfunctions2_function.sarvam_webhook",
    "google_cloudfunctions2_function.athulya_schedule_sync",
    "google_secret_manager_secret_iam_member.sarvam_webhook_secrets",
    "google_secret_manager_secret_iam_member.athulya_sync_secrets",
    "google_cloud_run_v2_service_iam_member.cloud_tasks_invokes_worker",
    "google_cloud_scheduler_job.athulya_schedule_sync",
    "google_cloud_scheduler_job.import_worker",
    "google_cloud_scheduler_job.native_maintenance",
    "google_storage_bucket_object.sarvam_webhook_source",
    "google_api_gateway_api_config.attendance",
    "google_api_gateway_gateway.attendance",
}
REPLACE = {
    "google_storage_bucket_object.sarvam_webhook_source",
    "google_api_gateway_api_config.attendance",
}
ENABLE = {
    "google_cloud_scheduler_job.athulya_schedule_sync",
    "google_cloud_scheduler_job.native_maintenance",
}

def check(plan, phase, project):
    validate(plan, "gcp", "dev")
    allowed = PREPARE if phase == "prepare" else ENABLE if phase == "enable" else RUNTIME
    changes = []
    for resource in plan.get("resource_changes", []):
        if resource.get("mode", "managed") != "managed":
            continue
        change = resource["change"]
        actions = change["actions"]
        if actions in (["no-op"], ["read"]):
            continue
        address = resource["address"]
        root = address.split("[", 1)[0]
        if root not in allowed:
            raise ValueError("Unexpected change: " + address)
        if "delete" in actions and not (phase == "activate" and root in REPLACE and "create" in actions):
            raise ValueError("Deletion not permitted: " + address)
        for values in (change.get("before") or {}, change.get("after") or {}):
            if values.get("project") and values["project"] != project:
                raise ValueError("Unexpected project: " + address)
        if phase == "enable":
            if actions != ["update"]:
                raise ValueError("Only existing scheduler activation is allowed: " + address)
            before, after = change.get("before") or {}, change.get("after") or {}
            if before.get("paused") is not True or after.get("paused") is not False:
                raise ValueError("Only unpausing schedulers is allowed: " + address)
            if any(before.get(k) != after.get(k) for k in before.keys() | after.keys() if k not in {"paused", "state", "last_attempt_time", "schedule_time", "user_update_time", "status"}):
                raise ValueError("Unexpected scheduler attribute change: " + address)
        changes.append((address, actions))
    return sorted(changes)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--plan", required=True)
    p.add_argument("--state", required=True)
    p.add_argument("--inputs", required=True)
    p.add_argument("--phase", choices=["prepare", "activate", "enable"], required=True)
    p.add_argument("--project", required=True)
    p.add_argument("--commit", required=True)
    args = p.parse_args()
    try:
        plan = json.loads(Path(args.plan).read_text())
        state = json.loads(Path(args.state).read_text())
        changes = check(plan, args.phase, args.project)
        # This is an action/state review token, not a hash of all plan values.
        # A fresh saved plan is guarded and applied in the same approved job.
        inputs = json.loads(Path(args.inputs).read_text())
        token = hashlib.sha256(json.dumps([args.commit, args.phase, state["lineage"], state["serial"], inputs, changes], sort_keys=True).encode()).hexdigest()
        for address, actions in changes:
            print(address + ": " + ", ".join(actions), file=sys.stderr)
        print(token)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print("Native plan rejected: " + str(exc), file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
