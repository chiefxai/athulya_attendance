#!/usr/bin/env python3
"""Validate Dev GCP-only backend deployment inputs."""
import argparse
import json
import sys
from pathlib import Path


def validate(values, project_id, region, state_bucket):
    if values.get("environment") != "dev":
        raise ValueError("Terraform environment must be dev")
    if project_id != "chief-voice-515315" or values.get("project_id") != project_id:
        raise ValueError("GCP project_id does not match the configured Dev project")
    if region != "asia-south1" or values.get("region") != region:
        raise ValueError("GCP region does not match the configured Dev region")
    if state_bucket != "chief-voice-515315-attendance-dev-tfstate":
        raise ValueError("GCP Terraform state bucket is not the Dev bucket")
    bucket_name = values.get("bucket_name")
    if not isinstance(bucket_name, str) or not bucket_name.startswith("attendance-dev-"):
        raise ValueError("recordings bucket must use the Dev namespace")
    if values.get("artifact_registry_repository_id") != "attendance-dev-images":
        raise ValueError("Artifact Registry repository does not match Dev")
    if values.get("api_gateway_api_id") != "attendance-dev-call-api":
        raise ValueError("API Gateway identifier does not match Dev")
    if values.get("frontend_domain") != "dev.calls.elvoryx.in":
        raise ValueError("frontend domain does not match Dev")
    if values.get("object_storage_mode") != "gcs":
        raise ValueError("Dev backend must use native GCS object storage")
    for name in ("api_secret_env", "worker_secret_env"):
        mapping = values.get(name)
        if not isinstance(mapping, dict) or not mapping:
            raise ValueError(f"{name} must be a non-empty mapping")
        if any(not isinstance(secret, str) or not secret.startswith("attendance-dev-") for secret in mapping.values()):
            raise ValueError(f"{name} contains a secret outside the Dev namespace")
    if values["api_secret_env"].get("CALL_TASK_SHARED_SECRET") != values["worker_secret_env"].get("CALL_TASK_SHARED_SECRET"):
        raise ValueError("API and worker must use the same Cloud Tasks shared secret")
    if values.get("dev_native_tasks_enabled") is not True:
        raise ValueError("Dev native Cloud Tasks must be enabled")
    if values.get("dev_native_queues_prepared") is not True:
        raise ValueError("Dev Cloud Tasks queues must be prepared")
    if values.get("dev_legacy_worker_gateway_fenced") is not True:
        raise ValueError("The legacy worker gateway path must remain fenced")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tfvars", required=True)
    parser.add_argument("--project-id", required=True)
    parser.add_argument("--region", required=True)
    parser.add_argument("--state-bucket", required=True)
    args = parser.parse_args()
    try:
        values = json.loads(Path(args.tfvars).read_text())
        if not isinstance(values, dict):
            raise ValueError("Terraform inputs must be a JSON object")
        validate(values, args.project_id, args.region, args.state_bucket)
    except (OSError, json.JSONDecodeError, ValueError, TypeError) as exc:
        print(f"Dev GCP-only environment check failed: {exc}", file=sys.stderr)
        return 1
    print("Dev GCP-only deployment inputs verified")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
