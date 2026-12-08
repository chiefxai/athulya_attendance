#!/usr/bin/env python3
"""Fail closed unless the Dev AWS plan only disables its two legacy triggers."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

from verify_plan_resources import validate

TRIGGERS = {
    "aws_cloudwatch_event_rule.attendance_tick": "is_enabled",
    "aws_lambda_event_source_mapping.worker_wake": "enabled",
}


def check(plan, account, region):
    validate(plan, "aws", "dev")
    expected_queue = f"arn:aws:sqs:{region}:{account}:attendance-dev-worker-wake"
    expected_rule = f"arn:aws:events:{region}:{account}:rule/attendance-dev-scheduled-maintenance"
    resources = {r["address"]: r.get("values", {}) for r in
                 plan.get("planned_values", {}).get("root_module", {}).get("resources", [])}
    for address, field in TRIGGERS.items():
        current = resources.get(address, {})
        if current.get(field) is not False:
            raise ValueError("Trigger is not planned disabled: " + address)
        if address.startswith("aws_cloudwatch"):
            if current.get("name") != "attendance-dev-scheduled-maintenance" or current.get("arn") != expected_rule:
                raise ValueError("Wrong EventBridge rule identity")
        elif (current.get("event_source_arn") != expected_queue or
              current.get("function_name") not in (
                  "attendance-dev-sqs-worker-bridge",
                  f"arn:aws:lambda:{region}:{account}:function:attendance-dev-sqs-worker-bridge")):
            raise ValueError("Wrong Lambda mapping identity")
    changes = []
    for r in plan.get("resource_changes", []):
        if r.get("mode", "managed") != "managed":
            continue
        change = r["change"]
        actions = change["actions"]
        if actions in (["no-op"], ["read"]):
            continue
        address = r["address"]
        if address not in TRIGGERS or actions != ["update"] or r.get("deposed"):
            raise ValueError("Unexpected AWS change: " + address)
        field = TRIGGERS[address]
        before, after = change.get("before") or {}, change.get("after") or {}
        if before.get(field) is not True or after.get(field) is not False:
            raise ValueError("Only disabling is allowed: " + address)
        unknown = change.get("after_unknown") or {}
        if any(before.get(k) != after.get(k) for k in before.keys() | after.keys()
               if k != field and unknown.get(k) is not True):
            raise ValueError("Unexpected AWS attribute change: " + address)
        changes.append((address, actions))
    return sorted(changes)


def main():
    p = argparse.ArgumentParser()
    for name in ("plan", "state", "inputs", "inventory", "source", "account", "region"):
        p.add_argument("--" + name, required=True)
    a = p.parse_args()
    try:
        plan, state, inputs, inventory = [
            json.loads(Path(path).read_text()) for path in (a.plan, a.state, a.inputs, a.inventory)]
        changes = check(plan, a.account, a.region)
        token = hashlib.sha256(json.dumps(
            [a.source, state["lineage"], state["serial"], inputs, inventory, changes],
            sort_keys=True).encode()).hexdigest()
        for address, actions in changes:
            print(address + ": " + ", ".join(actions), file=sys.stderr)
        print(token)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print("AWS pause plan rejected: " + str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
