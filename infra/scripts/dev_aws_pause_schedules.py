#!/usr/bin/env python3
"""Inventory or disable only Dev's dynamically created call schedules; retain all settings."""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

GROUP = "attendance-dev-call-jobs"
FIELDS = {
    "ActionAfterCompletion", "Description", "EndDate", "FlexibleTimeWindow",
    "GroupName", "KmsKeyArn", "Name", "ScheduleExpression", "ScheduleExpressionTimezone",
    "StartDate", "State", "Target",
}


def aws(region, *args):
    result = subprocess.run(["aws", *args, "--region", region, "--output", "json", "--no-cli-pager"],
                            check=False, capture_output=True, text=True)
    if result.returncode != 0:
        # Do not print schedule payloads, target input or secret values.
        raise ValueError("AWS command failed: " + " ".join(args[:2]))
    return json.loads(result.stdout or "{}")


def inventory(region, account):
    if region != "ap-south-1" or aws(region, "sts", "get-caller-identity").get("Account") != account:
        raise ValueError("Wrong AWS identity or region")
    schedules = aws(region, "scheduler", "list-schedules", "--group-name", GROUP)["Schedules"]
    records = []
    for summary in schedules:
        name = summary["Name"]
        if not re.fullmatch(r"call-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", name):
            raise ValueError("Unexpected schedule name in Dev group")
        record = aws(region, "scheduler", "get-schedule", "--group-name", GROUP, "--name", name)
        if (record.get("Name") != name or record.get("GroupName") != GROUP or
            record.get("State") not in ("ENABLED", "DISABLED") or
            record.get("Target", {}).get("Arn") != f"arn:aws:sqs:{region}:{account}:attendance-dev-worker-wake" or
            record.get("Target", {}).get("RoleArn") != f"arn:aws:iam::{account}:role/attendance-dev-eventbridge-call-target"):
            raise ValueError("Unexpected schedule identity or destination")
        records.append({k: v for k, v in record.items() if k in FIELDS})
    return sorted(records, key=lambda item: item["Name"])


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--region", required=True)
    p.add_argument("--account", required=True)
    p.add_argument("--inventory", required=True)
    p.add_argument("--disable", action="store_true")
    a = p.parse_args()
    path = Path(a.inventory)
    try:
        records = inventory(a.region, a.account)
        if a.disable:
            reviewed = json.loads(path.read_text())
            if records != reviewed:
                raise ValueError("Schedule inventory changed since review; generate a fresh plan")
            for record in records:
                if record["State"] != "ENABLED":
                    continue
                request = dict(record, State="DISABLED")
                aws(a.region, "scheduler", "update-schedule", "--cli-input-json", json.dumps(request))
            remaining = inventory(a.region, a.account)
            if remaining != [dict(r, State="DISABLED") for r in reviewed]:
                raise ValueError("Schedules changed or remain enabled; stop before GCP activation")
            print(f"Verified {len(remaining)} retained schedules, all disabled.")
        else:
            path.write_text(json.dumps(records, sort_keys=True))
            print(f"Inventory: {len(records)} schedules, {sum(r['State'] == 'ENABLED' for r in records)} enabled.")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print("AWS schedule pause stopped: " + str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
