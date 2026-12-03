#!/usr/bin/env python3
"""Fail closed when cloud identities, Terraform state, or resource names drift."""
import argparse
import json
import subprocess
import sys
from pathlib import Path


def fail(message):
    raise ValueError(message)


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"cannot read Terraform JSON inputs: {exc}")


def check(args, run=subprocess.check_output):
    env = args.environment
    if env not in ("dev", "prod"):
        fail("environment must be dev or prod")

    gcp = read_json(args.gcp_tfvars)
    aws = read_json(args.aws_tfvars)
    if gcp.get("environment") != env or aws.get("environment") != env:
        fail("Terraform environment value does not match the requested environment")
    if gcp.get("project_id") != args.gcp_project_id:
        fail("GCP project_id does not match configured environment project")
    if gcp.get("aws_account_id") != args.aws_account_id:
        fail("GCP workload identity provider is not restricted to the configured AWS account")
    if not str(aws.get("gcp_project_number", "")).isdigit():
        fail("AWS Lambda federation requires the numeric GCP project number")
    if aws.get("gcp_project_id") != args.gcp_project_id:
        fail("AWS Lambda federation project does not match the configured GCP project")
    if not isinstance(gcp.get("bucket_name"), str) or not gcp["bucket_name"].startswith(f"attendance-{env}-"):
        fail("recordings bucket must start with attendance-<environment>-")
    if gcp.get("artifact_registry_repository_id") != f"attendance-{env}-images":
        fail("Artifact Registry repository name does not match environment")
    if gcp.get("api_gateway_api_id") != f"attendance-{env}-call-api":
        fail("API Gateway identifier does not match environment")
    if env == "dev" and gcp.get("frontend_domain") != "dev.calls.elvoryx.in":
        fail("Dev frontend_domain must be dev.calls.elvoryx.in")
    for mapping_name in ("api_secret_env", "worker_secret_env"):
        mapping = gcp.get(mapping_name, {})
        if not mapping or any(not isinstance(v, str) or not v.startswith(f"attendance-{env}-") for v in mapping.values()):
            fail(f"{mapping_name} contains a secret outside the {env} namespace")

    secret_map = gcp.get("aws_lambda_secret_env", {})
    expected_secrets = {
        "API_GATEWAY_KEY": "api_gateway_key_secret_id",
        "EVENTBRIDGE_SCHEDULER_TOKEN": "scheduler_token_secret_id",
        "EVENTBRIDGE_SCHEDULE_MANAGER_TOKEN": "schedule_manager_token_secret_id",
    }
    for key, field in expected_secrets.items():
        secret_id = secret_map.get(key, "")
        if not isinstance(secret_id, str) or not secret_id.startswith(f"attendance-{env}-"):
            fail(f"GCP Secret Manager entry {key} does not use the {env} namespace")
        aws_secret_id = aws.get(field, "")
        if not isinstance(aws_secret_id, str) or not aws_secret_id.startswith(f"attendance-{env}-"):
            fail(f"{field} does not use the {env} GCP Secret Manager namespace")
        if aws_secret_id != secret_id:
            fail(f"AWS Lambda {field} does not match the GCP Secret Manager mapping")
    if not str(aws.get("api_gateway_url", "")).startswith("https://"):
        fail("AWS schedule manager requires a configured HTTPS GCP API Gateway URL")
    if aws.get("aws_region") != "ap-south-1":
        fail("AWS region does not match the configured EventBridge deployment region")

    expected_gcp_prefix = f"attendance/{env}/gcp"
    expected_aws_key = f"attendance/{env}/aws-eventbridge.tfstate"
    if (args.gcp_state_bucket, args.gcp_state_prefix) != (args.expected_gcp_state_bucket, expected_gcp_prefix):
        fail("GCP Terraform backend bucket or prefix does not match the environment")
    if (args.aws_state_bucket, args.aws_state_key) != (args.expected_aws_state_bucket, expected_aws_key):
        fail("AWS Terraform backend bucket or key does not match the environment")
    if f"attendance-{env}" not in args.gcp_state_bucket or f"attendance-{env}" not in args.aws_state_bucket:
        fail("Terraform state buckets must be separately named for the selected environment")

    active_project = run(["gcloud", "config", "get-value", "project"], text=True).strip()
    if active_project != args.gcp_project_id:
        fail(f"active GCP project {active_project!r} does not match configured project")
    if not args.skip_aws_identity:
        caller = json.loads(run(["aws", "sts", "get-caller-identity", "--output", "json"], text=True))
        if caller.get("Account") != args.aws_account_id:
            fail("AWS STS account does not match configured environment account")
    print(f"Environment isolation verified: {env}")


def main():
    parser = argparse.ArgumentParser()
    for key in ("environment", "gcp_project_id", "aws_account_id", "gcp_state_bucket", "gcp_state_prefix", "aws_state_bucket", "aws_state_key", "expected_gcp_state_bucket", "expected_aws_state_bucket", "gcp_tfvars", "aws_tfvars"):
        parser.add_argument("--" + key.replace("_", "-"), required=True)
    parser.add_argument("--skip-aws-identity", action="store_true", help="Skip checking caller AWS credentials for GCP-only workflows")
    args = parser.parse_args()
    try:
        check(args)
    except (ValueError, KeyError, TypeError, json.JSONDecodeError, subprocess.CalledProcessError) as exc:
        print(f"Environment isolation check failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
