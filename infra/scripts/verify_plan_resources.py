#!/usr/bin/env python3
"""Inspect structured Terraform plan JSON and reject cross-environment names."""
import argparse
import json
import sys
from pathlib import Path
from verify_vercel_frontend import verify as verify_vercel_frontend


GCP_FIELDS = {
    "google_storage_bucket": ("name",),
    "google_compute_network": ("name",),
    "google_compute_subnetwork": ("name",),
    "google_compute_router": ("name",),
    "google_compute_router_nat": ("name",),
    "google_compute_address": ("name",),
    "google_compute_global_address": ("name",),
    "google_compute_firewall": ("name",),
    "google_compute_disk": ("name",),
    "google_compute_resource_policy": ("name",),
    "google_compute_instance": ("name",),
    "google_cloud_run_v2_service": ("name",),
    "google_compute_region_network_endpoint_group": ("name",),
    "google_compute_backend_service": ("name",),
    "google_compute_url_map": ("name",),
    "google_compute_managed_ssl_certificate": ("name",),
    "google_compute_target_https_proxy": ("name",),
    "google_compute_target_http_proxy": ("name",),
    "google_compute_global_forwarding_rule": ("name",),
    "google_cloud_run_v2_job": ("name",),
    "google_cloudfunctions2_function": ("name",),
    "google_cloud_tasks_queue": ("name",),
    "google_cloud_scheduler_job": ("name",),
    "google_api_gateway_api": ("api_id",),
    "google_api_gateway_gateway": ("gateway_id",),
    "google_service_account": ("account_id",),
    "google_artifact_registry_repository": ("repository_id",),
    "google_secret_manager_secret_iam_member": ("secret_id",),
}
AWS_FIELDS = {
    "aws_sqs_queue": ("name",),
    "aws_iam_role": ("name",),
    "aws_lambda_function": ("function_name",),
    "aws_cloudwatch_log_group": ("name",),
    "aws_cloudwatch_metric_alarm": ("alarm_name",),
    "aws_cloudwatch_event_rule": ("name",),
    "aws_scheduler_schedule_group": ("name",),
    "aws_iam_instance_profile": ("name",),
    "aws_apigatewayv2_api": ("name",),
}


def validate(plan, provider, environment):
    if environment not in ("dev", "prod"):
        raise ValueError("environment must be dev or prod")
    fields = GCP_FIELDS if provider == "gcp" else AWS_FIELDS if provider == "aws" else None
    if fields is None:
        raise ValueError("provider must be gcp or aws")
    prefix = f"attendance-{environment}-"
    violations = []
    for change in plan.get("resource_changes", []):
        if not any(action in ("create", "update") for action in change.get("change", {}).get("actions", [])):
            continue
        resource_type = change.get("type")
        after = change.get("change", {}).get("after") or {}
        for field in fields.get(resource_type, ()):
            value = after.get(field)
            if value is None:
                continue  # Terraform has not computed it yet; input-level guards cover those fields.
            allowed_prefix = isinstance(value, str) and value.startswith(prefix)
            if provider == "gcp" and resource_type == "google_storage_bucket" and isinstance(value, str):
                allowed_prefix = allowed_prefix or f"-{prefix}" in value
            if provider == "aws" and resource_type == "aws_cloudwatch_log_group" and isinstance(value, str):
                allowed_prefix = allowed_prefix or f"/{prefix}" in value
            if not allowed_prefix:
                violations.append(f"{change.get('address', resource_type)}.{field}={value!r}")
    if violations:
        raise ValueError("resource names violate the environment namespace: " + "; ".join(violations))
    return True


# Existing frontend resources only. Match the actual Terraform addresses,
# not arbitrary resource names containing "frontend".
FRONTEND_ADDRESSES = {
    "google_cloud_run_v2_service.frontend",
    "google_cloud_run_v2_service_iam_member.frontend_public",
    "google_compute_global_address.frontend",
    "google_compute_region_network_endpoint_group.frontend",
    "google_compute_backend_service.frontend",
    "google_compute_url_map.frontend",
    "google_compute_managed_ssl_certificate.frontend",
    "google_compute_target_https_proxy.frontend",
    "google_compute_global_forwarding_rule.frontend_https",
    "google_compute_url_map.frontend_http_redirect",
    "google_compute_target_http_proxy.frontend_redirect",
    "google_compute_global_forwarding_rule.frontend_http",
}


def requires_frontend_cutover(plan, provider, environment):
    if provider != "gcp" or environment not in ("dev", "prod"):
        return False
    deleted = [change.get("address", "").removesuffix("[0]") for change in plan.get("resource_changes", [])
               if "delete" in change.get("change", {}).get("actions", [])]
    if not any(address in FRONTEND_ADDRESSES for address in deleted):
        return False
    unrelated = set(deleted) - FRONTEND_ADDRESSES
    if unrelated:
        raise ValueError("Frontend retirement plan also deletes unrelated resources: " + ", ".join(sorted(unrelated)))
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--plan-json", required=True)
    parser.add_argument("--provider", choices=("gcp", "aws"), required=True)
    parser.add_argument("--environment", choices=("dev", "prod"), required=True)
    args = parser.parse_args()
    try:
        plan = json.loads(Path(args.plan_json).read_text())
        validate(plan, args.provider, args.environment)
        if requires_frontend_cutover(plan, args.provider, args.environment):
            verify_vercel_frontend(args.environment, plan.get("variables", {}).get("sarvam_gateway_origin", {}).get("value"), plan.get("variables", {}).get("vercel_prod_domain", {}).get("value"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"Terraform planned-resource isolation check failed: {exc}", file=sys.stderr)
        return 1
    print(f"Terraform planned {args.provider.upper()} resource names match {args.environment}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
