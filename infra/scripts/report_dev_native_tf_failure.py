"""Report only fixed diagnostic categories and explicitly allowed resource addresses.

Terraform JSON logs can contain secrets, even in error details. Never echo any
raw line, diagnostic summary, detail, file path, or untrusted address.
"""
import argparse
import json
import re
from pathlib import Path

from verify_dev_listener_plan import ALLOWED

ADDRESSES = {"google_compute_instance.postgres"}
for root in ALLOWED - ADDRESSES:
    ADDRESSES.add(root)
    for suffix in ('[0]', '["calls"]', '["jobs"]', '["verify"]',
                   '["attendance-dev-call-task-secret"]', '["attendance-dev-database-url"]'):
        ADDRESSES.add(root + suffix)

PERMISSIONS = (
    "iam.roles.create", "iam.roles.get", "iam.roles.update",
    "cloudtasks.queues.getIamPolicy", "cloudtasks.queues.setIamPolicy",
    "cloudtasks.tasks.get", "osconfig.osPolicyAssignments.create",
    "osconfig.osPolicyAssignments.get", "osconfig.osPolicyAssignments.update",
    "osconfig.osPolicyAssignments.list", "osconfig.osPolicyAssignmentReports.get",
    "osconfig.osPolicyAssignmentReports.list", "osconfig.osPolicyAssignmentOperations.get",
    "serviceusage.services.use", "serviceusage.services.enable",
    "compute.instances.setMetadata", "compute.instances.setLabels",
    "iam.serviceAccounts.actAs",
)
CATEGORIES = (
    ("permission denied", r"permission.denied|forbidden|not authorized|don't have permission|does not have permission|access denied"),
    ("custom role rejected", r"role.{0,180}(not supported|not valid|invalid|does not exist|not found)"),
    ("invalid argument or configuration", r"invalid.argument|bad request|invalid value|validation failed|must be greater|must be positive"),
    ("API disabled", r"service.disabled|api.{0,180}(not enabled|has not been used|disabled)"),
    ("already exists", r"already.exists|already exists"),
    ("resource not found", r"not.found|does not exist"),
    ("state or saved plan changed", r"saved plan is stale|state lock|state changed|inconsistent dependency lock"),
    ("IAM policy conflict", r"etag|concurrent policy|conflict|conditionnotmet"),
    ("quota or rate limit", r"resource.exhausted|quota|rate.limit"),
    ("timeout or transient failure", r"deadline.exceeded|timed out|timeout|unavailable|internal.server.error"),
    ("provider failure", r"provider produced inconsistent|plugin did not respond|plugin crashed"),
    ("invalid OS policy or rollout", r"min_wait_duration|minwaitduration|rollout|os.policy"),
)
CODES = (400, 401, 403, 404, 409, 412, 429, 500, 502, 503, 504)

def safe_address(value):
    return value if isinstance(value, str) and value in ADDRESSES else "unidentified resource"

def summarize(lines):
    reports = []
    for line in lines:
        try:
            event = json.loads(line)
        except (TypeError, ValueError):
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "apply_errored":
            hook = event.get("hook") or {}
            if isinstance(hook, dict):
                resource = hook.get("resource") or {}
                if isinstance(resource, dict):
                    reports.append("Failed resource: " + safe_address(resource.get("addr")))
        diagnostic = event.get("diagnostic")
        if not isinstance(diagnostic, dict) or diagnostic.get("severity") != "error":
            continue
        value = " ".join(str(diagnostic.get(k, "")) for k in ("summary", "detail"))
        categories = [label for label, pattern in CATEGORIES if re.search(pattern, value, re.I)]
        codes = [str(code) for code in CODES if re.search(
            r"(?i)(?:googleapi:\s*error\s*|http(?: status)?[ :]+|status code[ :]+|code[=: ]+)" + str(code) + r"\b", value)]
        permissions = [permission for permission in PERMISSIONS if permission.lower() in value.lower()]
        reports.append("Diagnostic: " + safe_address(diagnostic.get("address")) +
                       "; category=" + (", ".join(categories) or "unclassified") +
                       "; HTTP code=" + (", ".join(codes) or "not reported") +
                       "; named permissions=" + (", ".join(permissions) or "none recognized"))
    return list(dict.fromkeys(reports)) or ["No recognized structured Terraform error; raw logs withheld."]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("log", nargs="?")
    parser.add_argument("--state-list")
    args = parser.parse_args()
    if args.state_list:
        addresses = set(Path(args.state_list).read_text().splitlines())
        print("Listener resources currently recorded in Terraform state:")
        for address in sorted(addresses & ADDRESSES):
            print(address)
        return
    if not args.log:
        parser.error("log path required")
    for report in summarize(Path(args.log).read_text(errors="replace").splitlines()):
        print(report)

if __name__ == "__main__":
    main()
