"""Strict allowlist for the first, disabled Dev listener infrastructure plan.

Only the disabled configuration can be approved. Never print metadata, scripts or inputs.
"""
import base64
import binascii

PROJECT = "chief-voice-515315"
REGION = "asia-south1"
VM = "google_compute_instance.postgres"
POLICY = "google_os_config_os_policy_assignment.dev_outbox_listener"
MEMBER = f"serviceAccount:attendance-dev-postgres-vm@{PROJECT}.iam.gserviceaccount.com"
QUEUES = {
    "attendance-dev-sarvam-call-dispatch",
    "attendance-dev-native-jobs",
    "attendance-dev-native-verify",
}
ROLE = f"projects/{PROJECT}/roles/attendanceDevOutboxDeliveryReader"
ALLOWED = {
    VM, POLICY,
    "google_project_service.dev_outbox_osconfig",
    "google_artifact_registry_repository_iam_member.dev_outbox_image_reader",
    "google_secret_manager_secret_iam_member.dev_outbox_secrets",
    "google_cloud_tasks_queue_iam_member.dev_outbox_publisher",
    "google_cloud_tasks_queue_iam_member.dev_outbox_delivery_reader",
    "google_project_iam_custom_role.dev_outbox_delivery_reader",
    "google_service_account_iam_member.dev_outbox_attach_worker",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def vm_update(before, after, actions, *, enabled=False, image=""):
    require(actions == ["update"], "Listener preparation cannot create, delete or replace the database VM")
    require(before.get("name") == after.get("name") == "attendance-dev-postgres"
            and before.get("zone") == after.get("zone") == REGION + "-a",
            "Wrong listener VM identity")
    require(before.get("deletion_protection") is True and after.get("deletion_protection") is True,
            "Database VM deletion protection must remain enabled")
    # Provider-computed label/metadata fingerprints can change; all other VM
    # properties (including startup script, disks, network and machine type)
    # must remain identical.
    computed = {"label_fingerprint", "metadata_fingerprint", "terraform_labels", "effective_labels"}
    require(all(before.get(k) == after.get(k) for k in before.keys() | after.keys()
                if k not in computed | {"metadata", "labels"}),
            "Unexpected database VM attribute change")
    old_labels, labels = before.get("labels") or {}, after.get("labels") or {}
    require(labels == {**old_labels, "attendance-outbox": "dev-postgres"},
            "Unexpected database VM labels")
    old_metadata, metadata = before.get("metadata") or {}, after.get("metadata") or {}
    require(metadata.get("enable-osconfig") == "TRUE"
            and all(old_metadata.get(k) == metadata.get(k) for k in old_metadata.keys() | metadata.keys()
                    if k not in {"enable-osconfig", "attendance-outbox-script"}),
            "Unexpected database VM metadata")
    try:
        script = base64.b64decode(metadata["attendance-outbox-script"], validate=True).decode()
    except (KeyError, TypeError, ValueError, binascii.Error):
        raise ValueError("Invalid listener configuration script") from None
    require("attendance-dev-postgres" in script and "systemctl disable --now attendance-native-outbox.service" in script,
            "Missing listener disable path")
    # Verify the generated configuration itself, not merely a flag in input JSON.
    import json
    import re
    match = re.search(r"printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d > /etc/attendance-outbox/config.json.new", script)
    require(match is not None, "Missing embedded listener configuration")
    try:
        config = json.loads(base64.b64decode(match.group(1), validate=True))
    except (ValueError, TypeError, binascii.Error):
        raise ValueError("Invalid embedded listener configuration") from None
    require(config.get("enabled") is enabled and config.get("image") == image,
            "Listener configuration does not match the reviewed activation state")
    require(config.get("env", {}).get("ENVIRONMENT") == "dev"
            and config.get("env", {}).get("GOOGLE_CLOUD_PROJECT") == PROJECT,
            "Wrong embedded listener environment")


def check_listener_plan(plan, project):
    require(project == PROJECT, "Wrong Dev listener project")
    changes = []
    for r in plan.get("resource_changes", []):
        if r.get("mode", "managed") != "managed":
            continue
        address = r["address"]
        change = r["change"]
        actions = change["actions"]
        before, after = change.get("before") or {}, change.get("after") or {}
        if address in ('google_cloud_scheduler_job.native_maintenance["reconcile"]',
                       'google_cloud_scheduler_job.native_maintenance["retention"]',
                       "google_cloud_scheduler_job.athulya_schedule_sync",
                       "google_cloud_scheduler_job.import_worker"):
            require(after.get("paused") is True, "Schedulers must remain paused during listener preparation")
        importing = change.get("importing")
        if importing is not None:
            require(address == "google_project_iam_custom_role.dev_outbox_delivery_reader[0]"
                    and not r.get("deposed") and actions == ["no-op"]
                    and importing.get("id") == ROLE
                    and after.get("project") == PROJECT
                    and after.get("role_id") == "attendanceDevOutboxDeliveryReader"
                    and after.get("title") == "Attendance Dev outbox delivery reader"
                    and after.get("stage") == "GA"
                    and after.get("permissions") == ["cloudtasks.tasks.get"]
                    and after.get("deleted") in (None, False),
                    "Only the unchanged administrator-created Dev task reader role may be imported")
            changes.append((address, ["import"]))
            continue
        if actions in (["no-op"], ["read"]):
            continue
        root = address.split("[", 1)[0]
        require(root in ALLOWED and not r.get("deposed"), "Unexpected listener plan change: " + address)
        require(actions in (["create"], ["update"]), "Destructive listener plan change: " + address)
        require(after.get("project") in (None, PROJECT), "Wrong listener resource project: " + address)
        if root == VM:
            vm_update(before, after, actions)
        elif root == POLICY:
            require(after.get("name") == "attendance-dev-outbox-listener" and
                    after.get("location") == REGION + "-a" and after.get("deletion_policy") == "PREVENT",
                    "Wrong OS policy identity")
            filters = after.get("instance_filter") or []
            require(len(filters) == 1 and filters[0].get("all") is False and
                    filters[0].get("inclusion_labels") == [{"labels": {"attendance-outbox": "dev-postgres"}}],
                    "OS policy must target only the tagged Dev database VM")
            policies = after.get("os_policies") or []
            require(len(policies) == 1 and policies[0].get("id") == "native-outbox-listener"
                    and policies[0].get("mode") == "ENFORCEMENT", "Unexpected OS policy")
            resources = [res for group in policies[0].get("resource_groups", [])
                         for res in group.get("resources", [])]
            require(len(resources) == 1 and resources[0].get("id") == "supervised-listener"
                    and resources[0].get("exec") and not resources[0].get("pkg"),
                    "Preparation must not install Docker or start the listener")
            validation = resources[0]["exec"][0]["validate"][0].get("script", "")
            require('if [ "false" = true ]' in validation, "OS policy does not enforce disabled state")
        elif root == "google_project_service.dev_outbox_osconfig":
            require(actions == ["create"] and after.get("service") == "osconfig.googleapis.com"
                    and after.get("disable_on_destroy") is False, "Unexpected OS Config API change")
        elif root == "google_project_iam_custom_role.dev_outbox_delivery_reader":
            raise ValueError("Role creation or modification is not permitted in CI; administrator bootstrap and reviewed import required")
        else:
            require(actions == ["create"] and after.get("member") == MEMBER and not after.get("condition"),
                    "Unexpected listener IAM grant: " + address)
            if root == "google_artifact_registry_repository_iam_member.dev_outbox_image_reader":
                require(after.get("location") == REGION and after.get("repository") == "attendance-dev-images"
                        and after.get("role") == "roles/artifactregistry.reader", "Unexpected registry IAM grant")
            elif root == "google_secret_manager_secret_iam_member.dev_outbox_secrets":
                require(after.get("role") == "roles/secretmanager.secretAccessor"
                        and after.get("secret_id") in {"attendance-dev-call-task-secret", "attendance-dev-database-url"}, "Unexpected secret IAM grant")
            elif root == "google_service_account_iam_member.dev_outbox_attach_worker":
                require(after.get("role") == "roles/iam.serviceAccountUser" and
                        after.get("service_account_id") == f"projects/{PROJECT}/serviceAccounts/attendance-dev-worker@{PROJECT}.iam.gserviceaccount.com",
                        "Unexpected worker identity grant")
            else:
                expected = ROLE if root.endswith("dev_outbox_delivery_reader") else "roles/cloudtasks.enqueuer"
                require(after.get("location") == REGION and after.get("name") in QUEUES
                        and after.get("role") == expected, "Unexpected Cloud Tasks IAM grant")
        changes.append((address, actions))
    return sorted(changes)
