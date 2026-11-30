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
    if not isinstance(gcp.get("bucket_name"), str) or not gcp["bucket_name"].startswith(f"attendance-{env}-"):
        fail("recordings bucket must start with attendance-<environment>-")
    if gcp.get("artifact_registry_repository_id") != f"attendance-{env}-images":
        fail("Artifact Registry repository name does not match environment")
    if gcp.get("api_gateway_api_id") != f"attendance-{env}-call-api":
        fail("API Gateway identifier does not match environment")
    for mapping_name in ("api_secret_env", "worker_secret_env"):
        mapping = gcp.get(mapping_name, {})
        if not mapping or any(not isinstance(v, str) or not v.startswith(f"attendance-{env}-") for v in mapping.values()):
            fail(f"{mapping_name} contains a secret outside the {env} namespace")

    account = args.aws_account_id
    for name in ("schedule_manager_token_secret_arn", "api_gateway_key_secret_arn", "scheduler_token_secret_arn"):
        arn = aws.get(name, "")
        parts = arn.split(":")
        if len(parts) < 7 or parts[0] != "arn" or parts[1] != "aws" or parts[2] != "secretsmanager" or parts[4] != account:
            fail(f"{name} is not a Secrets Manager ARN in the configured AWS account")
        if not parts[6].startswith(f"attendance-{env}-"):
            fail(f"{name} does not use the {env} resource namespace")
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
    caller = json.loads(run(["aws", "sts", "get-caller-identity", "--output", "json"], text=True))
    if caller.get("Account") != account:
        fail("AWS STS account does not match configured environment account")
    print(f"Environment isolation verified: {env}")


def main():
    parser = argparse.ArgumentParser()
    for key in ("environment", "gcp_project_id", "aws_account_id", "gcp_state_bucket", "gcp_state_prefix", "aws_state_bucket", "aws_state_key", "expected_gcp_state_bucket", "expected_aws_state_bucket", "gcp_tfvars", "aws_tfvars"):
        parser.add_argument("--" + key.replace("_", "-"), required=True)
    args = parser.parse_args()
    try:
        check(args)
    except (ValueError, KeyError, TypeError, json.JSONDecodeError, subprocess.CalledProcessError) as exc:
        print(f"Environment isolation check failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
