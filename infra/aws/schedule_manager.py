import datetime
import hmac
import json
import os
import re
import boto3

scheduler = boto3.client("scheduler")


def response(status, body):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body),
    }


def handler(event, _context):
    expected = os.environ.get("SCHEDULE_MANAGER_TOKEN", "")
    headers = {str(k).lower(): str(v) for k, v in (event.get("headers") or {}).items()}
    authorization = headers.get("authorization", "")
    supplied = authorization[7:].strip() if authorization[:7].lower() == "bearer " else ""
    if len(expected) < 32 or not hmac.compare_digest(expected, supplied):
        return response(401, {"error": "unauthorized"})
    if ((event.get("requestContext") or {}).get("http") or {}).get("method") != "POST":
        return response(405, {"error": "method_not_allowed"})

    try:
        raw = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            import base64
            raw = base64.b64decode(raw, validate=True).decode("utf-8")
        if len(raw) > 4096:
            return response(413, {"error": "request_too_large"})
        payload = json.loads(raw)
        job_id = str(payload.get("jobId", ""))
        if not re.fullmatch(r"[A-Fa-f0-9-]{36}", job_id):
            return response(400, {"error": "invalid_job_id"})
        run_at = datetime.datetime.fromisoformat(str(payload.get("runAt", "")).replace("Z", "+00:00"))
        if run_at.tzinfo is None:
            return response(400, {"error": "run_at_must_include_timezone"})
        run_at = run_at.astimezone(datetime.timezone.utc)
        minimum = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=1)
        if run_at < minimum:
            run_at = minimum.replace(second=0, microsecond=0) + datetime.timedelta(minutes=1)

        name = "call-" + job_id.lower()
        group = os.environ["SCHEDULE_GROUP"]
        request = {
            "Name": name,
            "GroupName": group,
            "ScheduleExpression": "at(" + run_at.strftime("%Y-%m-%dT%H:%M:%S") + ")",
            "ScheduleExpressionTimezone": "UTC",
            "FlexibleTimeWindow": {"Mode": "OFF"},
            "ActionAfterCompletion": "DELETE",
            "Target": {
                "Arn": os.environ["WAKE_QUEUE_ARN"],
                "RoleArn": os.environ["SCHEDULER_TARGET_ROLE_ARN"],
                "Input": json.dumps({"jobId": job_id}, separators=(",", ":")),
            },
        }
        try:
            scheduler.create_schedule(**request)
        except scheduler.exceptions.ConflictException:
            scheduler.update_schedule(**request)
        return response(200, {"scheduled": True, "scheduleName": name})
    except (ValueError, TypeError, KeyError, json.JSONDecodeError):
        return response(400, {"error": "invalid_schedule_request"})
    except Exception as exc:
        print("[eventbridge-schedule-manager] schedule write failed", type(exc).__name__)
        return response(503, {"error": "schedule_write_failed"})
