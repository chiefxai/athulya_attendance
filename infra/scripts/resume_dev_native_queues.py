"""Review and resume only the three existing Dev queues; no Terraform mutations.

An operator verifies database integrity and listener runtime independently.
The review token binds the current queue inventory and deployed revisions.
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

PROJECT = "chief-voice-515315"
REGION = "asia-south1"
ROOT = Path(__file__).resolve().parents[2]
QUEUES = {
    "attendance-dev-native-verify": (2, 2),
    "attendance-dev-native-jobs": (2, 2),
    "attendance-dev-sarvam-call-dispatch": (4, 0.25),
}
SCHEDULERS = ("attendance-dev-import-worker", "attendance-dev-athulya-twice-daily-sync",
              "attendance-dev-native-reconcile", "attendance-dev-native-retention")

def require(condition, message):
    if not condition:
        raise ValueError(message)

def gcloud(*args):
    # Arguments here are fixed Dev resource names, not secrets or task bodies.
    label = " ".join(a for a in args if not a.startswith("--format"))
    print("Checking: " + label, file=sys.stderr, flush=True)
    try:
        result = subprocess.run(["gcloud", *args, "--project", PROJECT, "--quiet"],
                                check=True, capture_output=True, text=True, timeout=90)
    except subprocess.CalledProcessError as exc:
        diagnostic = exc.stderr or ""
        # Never dump raw stderr: it may contain a service response or credentials.
        permissions = sorted(set(re.findall(
            r"\\b(?:osconfig|cloudtasks|cloudscheduler|compute|run|cloudfunctions)\\.[A-Za-z0-9_]+\\.[A-Za-z0-9_]+\\b",
            diagnostic)))
        if re.search(r"permission.denied|PERMISSION_DENIED|not have permission|forbidden|403", diagnostic, re.I):
            reason = "permission denied"
        elif re.search(r"not.found|NOT_FOUND|404", diagnostic, re.I):
            reason = "resource not found"
        elif re.search(r"unrecognized arguments|invalid choice|INVALID_ARGUMENT", diagnostic, re.I):
            reason = "invalid command or argument"
        else:
            reason = "command failed"
        raise ValueError("gcloud " + label + ": " + reason
                         + ("; permissions: " + ", ".join(permissions) if permissions else "")
                         + "; exit status " + str(exc.returncode)) from None
    except subprocess.TimeoutExpired:
        raise ValueError("gcloud " + label + ": timed out") from None
    return result.stdout

def read(*args):
    return json.loads(gcloud(*args, "--format=json"))

def queue_info(name):
    return read("tasks", "queues", "describe", name, "--location", REGION)

def verify_schedulers():
    for name in SCHEDULERS:
        data = read("scheduler", "jobs", "describe", name, "--location", REGION)
        require(data.get("state") == "PAUSED", "Scheduler not paused: " + name)

def timestamp(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))

def review_snapshot(now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    verify_schedulers()
    settings = json.loads((ROOT/"infra/environments/dev/native-listener-settings.json").read_text())
    release = json.loads((ROOT/"infra/environments/dev/native-listener-release.json").read_text())
    require(settings.get("dev_outbox_listener_managed") is True and settings.get("dev_outbox_listener_enabled") is True
            and settings.get("dev_outbox_listener_image") == release["image_digest"], "Listener desired state not enabled")
    vm = read("compute", "instances", "describe", "attendance-dev-postgres", "--zone", REGION+"-a")
    require(vm.get("status") == "RUNNING" and vm.get("deletionProtection") is True, "Dev VM not ready")
    policy = read("compute", "os-config", "os-policy-assignments", "describe", "attendance-dev-outbox-listener", "--location", REGION+"-a")
    require(policy.get("rolloutState") == "SUCCEEDED" and policy.get("deleted") is not True
            and policy.get("revisionId"), "Listener OS policy rollout incomplete")
    report = read("compute", "os-config", "os-policy-assignment-reports", "describe", "attendance-dev-outbox-listener",
                  "--instance", "attendance-dev-postgres", "--location", REGION+"-a")
    policies = report.get("osPolicyCompliances") or []
    require(len(policies) == 1 and policies[0].get("osPolicyId") == "native-outbox-listener"
            and policies[0].get("complianceState") == "COMPLIANT"
            and report.get("osPolicyAssignment", "").endswith("/osPolicyAssignments/attendance-dev-outbox-listener@"+policy["revisionId"]), "Current listener policy is not compliant")
    revisions = {}
    for service in ("attendance-dev-api", "attendance-dev-worker"):
        svc = read("run", "services", "describe", service, "--region", REGION)
        status, spec = svc["status"], svc["spec"]["template"]["spec"]
        require(status.get("latestReadyRevisionName") and status["latestReadyRevisionName"] == status.get("latestCreatedRevisionName"), "Cloud Run not ready: "+service)
        container = spec["containers"][0]
        require(container["image"] == release["image_tag"], "Backend release changed: "+service)
        env = {x["name"]:x.get("value") for x in container.get("env", [])}
        require(env.get("NATIVE_TASKS_ENABLED") == "true" and env.get("MAX_CONCURRENT_CALLS") == "4", "Unexpected native runtime configuration: "+service)
        revisions[service] = status["latestReadyRevisionName"]
    for name in ("attendance-dev-sarvam-webhook", "attendance-dev-athulya-schedule-sync"):
        fn = read("functions", "describe", name, "--gen2", "--region", REGION)
        config = fn["serviceConfig"]
        require(fn.get("state") == "ACTIVE" and config.get("environmentVariables",{}).get("NATIVE_TASKS_ENABLED") == "true"
                and config.get("allTrafficOnLatestRevision") is True, "Native function not ready: "+name)
        revisions[name] = config["revision"]
    inventory = {}
    for name, (concurrent, rate) in QUEUES.items():
        q = queue_info(name)
        require(q.get("name","").endswith("/locations/"+REGION+"/queues/"+name) and q.get("state") == "PAUSED", "Queue not paused: "+name)
        limits = q["rateLimits"]
        require(limits.get("maxConcurrentDispatches") == concurrent and limits.get("maxDispatchesPerSecond") == rate
                and q["retryConfig"].get("maxAttempts") == 10 and not q.get("httpTarget") and not q.get("appEngineRoutingOverride"),
                "Queue rate/retry/routing changed: "+name)
        # Basic response view only; never inspect task bodies or credentials.
        tasks = read("tasks", "list", "--queue", name, "--location", REGION)
        items = []
        for task in tasks:
            task_name = task.get("name","")
            require(task_name.startswith(q["name"]+"/tasks/") and re.fullmatch(r"job-[a-f0-9]{64}", task_name.rsplit("/",1)[-1]),
                    "Unexpected task identity: "+name)
            require(task.get("dispatchCount",0) == 0 and task.get("responseCount",0) == 0, "Previously dispatched task requires separate review: "+name)
            due = timestamp(task["scheduleTime"])
            # Do not automatically release a backlog of overdue real calls.
            require(due > now, "Overdue task requires separate review: "+name)
            items.append({"name":task_name,"scheduleTime":task["scheduleTime"]})
        inventory[name] = {"limits":limits,"retry":q["retryConfig"],"tasks":sorted(items,key=lambda x:x["name"])}
        first = min((x["scheduleTime"] for x in items), default="none")
        print(f"{name}: PAUSED; {len(items)} undispatched tasks; earliest UTC: {first}", file=sys.stderr)
    return {"project":PROJECT,"region":REGION,"policyRevision":policy["revisionId"],
            "vmId":vm["id"],"revisions":revisions,"image":release["image_digest"],"queues":inventory}

def token(snapshot, commit):
    return hashlib.sha256(json.dumps([commit,snapshot],sort_keys=True,separators=(",",":")).encode()).hexdigest()

def resume(snapshot):
    # No purge, recreation, limit modification or forced task execution.
    # A partial failure is stopped and reported, never silently retried.
    for name in QUEUES:
        verify_schedulers()
        require(queue_info(name).get("state") == "PAUSED", "Queue state changed before resume: "+name)
        gcloud("tasks","queues","resume",name,"--location",REGION)
        require(queue_info(name).get("state") == "RUNNING", "Queue did not resume: "+name)
        print("Resumed: "+name)
    verify_schedulers()
    require(all(queue_info(name).get("state") == "RUNNING" for name in QUEUES), "Final queue state check failed")

def main():
    try:
        require(os.environ.get("PROJECT") == PROJECT and os.environ.get("REGION") == REGION
                and os.environ.get("GITHUB_REF") == "refs/heads/dev", "Wrong Dev identity")
        op = os.environ.get("OPERATION")
        require(op in ("plan","apply"), "Invalid operation")
        snapshot = review_snapshot()
        reviewed = token(snapshot, os.environ["GITHUB_SHA"])
        print("Review token: "+reviewed)
        with open(os.environ["GITHUB_STEP_SUMMARY"],"a") as f:
            f.write("Review token: "+reviewed+"\n")
        if op == "apply":
            require(os.environ.get("CONFIRMED") == "true" and os.environ.get("REVIEW") == reviewed,
                    "Review token mismatch or readiness not confirmed; rerun plan")
            require(review_snapshot() == snapshot, "Delivery inventory changed before resume")
            resume(snapshot)
            print("Three native Dev queues running. All four schedulers remain paused.")
        return 0
    except (ValueError,KeyError,TypeError,subprocess.SubprocessError,OSError) as exc:
        # Do not print subprocess output, full resource JSON, tokens, or task bodies.
        print("Delivery blocked or partially applied; inspect actual queue states before retrying. "
              + (str(exc) if isinstance(exc,ValueError) and not isinstance(exc,json.JSONDecodeError) else type(exc).__name__), file=sys.stderr)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
