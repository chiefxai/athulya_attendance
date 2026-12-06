#!/usr/bin/env python3
"""Fail closed unless the targeted retirement deletes exactly one Dev frontend."""
import json
import sys
from pathlib import Path
from verify_plan_resources import FRONTEND_ADDRESSES


def verify(plan, address, suffix, project):
    if address.removesuffix("[0]") not in FRONTEND_ADDRESSES or not address.endswith("[0]"):
        raise ValueError("Unknown legacy frontend address")
    changes = [r for r in plan.get("resource_changes", [])
               if r.get("change", {}).get("actions") not in (["no-op"], ["read"])]
    if len(changes) != 1 or changes[0].get("address") != address or changes[0]["change"]["actions"] != ["delete"]:
        raise ValueError("Expected exactly one selected frontend deletion; refusing other changes")
    before = changes[0]["change"].get("before") or {}
    expected = "attendance-dev-frontend" + ("-" + suffix if suffix else "")
    name = before.get("name")
    if name not in (expected, f"projects/{project}/locations/{before.get('location')}/services/{expected}"):
        raise ValueError("Unexpected Dev frontend resource name")
    if before.get("project") != project:
        raise ValueError("Unexpected GCP project in retirement plan")
    if address == "google_cloud_run_v2_service_iam_member.frontend_public[0]" and (
        before.get("member") != "allUsers" or before.get("role") != "roles/run.invoker"
    ):
        raise ValueError("Unexpected frontend IAM binding")
    return True


if __name__ == "__main__":
    plan_path, address, suffix, project = sys.argv[1:]
    verify(json.loads(Path(plan_path).read_text()), address, suffix, project)
