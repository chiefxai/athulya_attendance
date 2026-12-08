#!/usr/bin/env python3
"""Dev native cutover plan allowlist. Never emit Terraform values or secrets."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from verify_plan_resources import validate
from verify_dev_listener_plan import check_listener_plan
from verify_dev_listener_activation_plan import check_listener_activation_plan

PREPARE = {
    "google_cloud_tasks_queue.native_background",
    "google_cloud_tasks_queue_iam_member.native_publishers",
    "google_service_account_iam_member.native_publishers_attach_worker_identity",
}
FENCE = "google_cloud_run_v2_service_iam_member.gateway_invokes_worker"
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

IMPORT_WORKER = "google_cloud_scheduler_job.import_worker"
SOURCE_ADDRESS = "google_storage_bucket_object.sarvam_webhook_source"
FUNCTION_ADDRESSES = (
    "google_cloudfunctions2_function.sarvam_webhook",
    "google_cloudfunctions2_function.athulya_schedule_sync",
)


def obsolete_source_zip(plan, resource, project):
    """Permit only deposed source ZIP cleanup, never the current object or bucket."""
    if resource["address"] != SOURCE_ADDRESS or not resource.get("deposed"):
        return False
    change = resource["change"]
    if change["actions"] != ["delete"]:
        return False
    before = change.get("before") or {}
    expected_bucket = f"{project}-attendance-dev-function-source"

    def source_key(values):
        bucket, name = values.get("bucket"), values.get("name")
        if bucket == expected_bucket and isinstance(name, str) and re.fullmatch(r"functions/sarvam-webhook-[a-f0-9]{64}\.zip", name):
            return bucket, name
        return None

    old = source_key(before)
    if old is None:
        return False
    # Read the surviving object's planned values, not the deposed change.
    resources = {
        item["address"]: item.get("values") or {}
        for item in plan.get("planned_values", {}).get("root_module", {}).get("resources", [])
    }
    current = source_key(resources.get(SOURCE_ADDRESS, {}))
    if current is None or current == old:
        return False
    # Both functions must reference the surviving archive in the planned configuration.
    for address in FUNCTION_ADDRESSES:
        try:
            storage = resources[address]["build_config"][0]["source"][0]["storage_source"][0]
        except (KeyError, IndexError, TypeError):
            return False
        if (storage.get("bucket"), storage.get("object")) != current:
            return False
    return True


def check(plan, phase, project):
    validate(plan, "gcp", "dev")
    if phase == "listener-prepare":
        return check_listener_plan(plan, project)
    if phase == "listener-activate":
        return check_listener_activation_plan(plan, project)
    allowed = PREPARE if phase == "prepare" else {FENCE} if phase == "fence" else ENABLE if phase == "enable" else RUNTIME
    changes = []
    for resource in plan.get("resource_changes", []):
        if resource.get("mode", "managed") != "managed":
            continue
        change = resource["change"]
        actions = change["actions"]
        address = resource["address"]
        if address == 'google_cloud_scheduler_job.native_maintenance["reconcile"]' and (change.get("after") or {}).get("paused") is not True:
            raise ValueError("Native Dev reconciliation must remain paused")
        if actions in (["no-op"], ["read"]):
            continue
        root = address.split("[", 1)[0]
        if root not in allowed:
            raise ValueError("Unexpected change: " + address)
        if phase == "fence":
            before = change.get("before") or {}
            # The Google IAM provider normalizes name to the fully-qualified
            # service resource ID. Accept only that exact ID or the short name
            # with explicit matching project and location.
            full_name = f"projects/{project}/locations/asia-south1/services/attendance-dev-worker"
            name = before.get("name")
            full_identity = (name == full_name and before.get("project") in (None, "", project)
                             and before.get("location") in (None, "", "asia-south1"))
            short_identity = (name == "attendance-dev-worker" and before.get("project") == project
                              and before.get("location") == "asia-south1")
            expected_member = f"serviceAccount:attendance-dev-api-gateway@{project}.iam.gserviceaccount.com"
            if (address not in (FENCE, FENCE + "[0]") or actions != ["delete"] or resource.get("deposed") or
                not (full_identity or short_identity) or before.get("role") != "roles/run.invoker" or
                before.get("member") != expected_member or before.get("condition")):
                raise ValueError("Only the exact unconditional Dev gateway worker invoker grant may be revoked: " +
                                 address + " (service_identity_match=" + str(full_identity or short_identity) +
                                 ", role_match=" + str(before.get("role") == "roles/run.invoker") +
                                 ", member_match=" + str(before.get("member") == expected_member) + ")")
            changes.append((address, actions))
            continue
        if "delete" in actions:
            replacement = phase == "activate" and root in REPLACE and "create" in actions
            obsolete_zip = phase == "activate" and obsolete_source_zip(plan, resource, project)
            if not (replacement or obsolete_zip):
                raise ValueError("Deletion not permitted: " + address +
                                 " (actions=" + ",".join(actions) +
                                 ", deposed=" + str(bool(resource.get("deposed"))) + ")")
        if phase == "activate" and root == IMPORT_WORKER:
            before, after = change.get("before") or {}, change.get("after") or {}
            volatile = {"state", "last_attempt_time", "schedule_time", "user_update_time", "status"}
            if (actions != ["update"] or before.get("paused") is not True or after.get("paused") is not True or
                before.get("schedule") != "* * * * *" or after.get("schedule") != "*/15 * * * *" or
                any(before.get(k) != after.get(k) for k in before.keys() | after.keys()
                    if k not in volatile | {"paused", "schedule"})):
                raise ValueError("Native activation may only slow the paused import-worker scheduler to the 15-minute fallback cadence")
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
        changes.append((address + (" [deposed]" if resource.get("deposed") else ""), actions))
    return sorted(changes)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--plan", required=True)
    p.add_argument("--state", required=True)
    p.add_argument("--inputs", required=True)
    p.add_argument("--phase", choices=["prepare", "fence", "activate", "enable", "listener-prepare", "listener-activate"], required=True)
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
        reviewed = [args.commit, args.phase, state["lineage"], state["serial"], inputs, changes]
        if args.phase in ("listener-prepare", "listener-activate"):
            # Bind the exact known planned values and unknown-value shape of every
            # changed managed resource to the token, not only its address/actions.
            # These values are hashed locally and never emitted to logs.
            reviewed.append(sorted([(r["address"], r["change"].get("before"), r["change"].get("after"),
                                     r["change"].get("after_unknown"), r["change"].get("importing"))
                                    for r in plan.get("resource_changes", [])
                                    if r.get("mode", "managed") == "managed"
                                    and (r["change"]["actions"] not in (["no-op"], ["read"]) or r["change"].get("importing") is not None)],
                                   key=lambda r: r[0]))
        token = hashlib.sha256(json.dumps(reviewed, sort_keys=True).encode()).hexdigest()
        for address, actions in changes:
            print(address + ": " + ", ".join(actions), file=sys.stderr)
        print(token)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print("Native plan rejected: " + str(exc), file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
