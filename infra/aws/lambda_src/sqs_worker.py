"""SQS-to-GCP worker bridge. SQS remains the durable wake queue."""
import json
import os
import urllib.error
import urllib.request

from gcp_secret_manager import get_secret


def _dispatch(record):
    try:
        event = json.loads(record.get("body") or "{}")
    except (TypeError, json.JSONDecodeError):
        raise RuntimeError("invalid_eventbridge_message") from None

    api_url = os.environ.get("WORKER_API_URL", "")
    if not api_url:
        raise RuntimeError("worker_bridge_configuration_missing")
    api_key = get_secret(os.environ.get("API_GATEWAY_KEY_SECRET_ID"))
    scheduler_token = get_secret(os.environ.get("EVENTBRIDGE_SCHEDULER_TOKEN_SECRET_ID"))
    body = json.dumps({
        "eventId": str(event.get("jobId") or event.get("id") or "")[:128],
        "requestedAt": event.get("time"),
    }).encode("utf-8")
    request = urllib.request.Request(
        api_url,
        data=body,
        method="POST",
        headers={
            "content-type": "application/json",
            "x-api-key": api_key,
            "x-eventbridge-token": f"Bearer {scheduler_token}",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=105) as response:
            if response.status < 200 or response.status >= 300:
                raise RuntimeError(f"worker_gateway_status_{response.status}")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"worker_gateway_status_{exc.code}") from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError("worker_gateway_unavailable") from None


def handler(event, _context):
    failures = []
    for record in event.get("Records", []):
        try:
            _dispatch(record)
        except Exception as exc:
            print(json.dumps({
                "event": "sqs_worker_dispatch_failed",
                "messageId": str(record.get("messageId", ""))[:128],
                "reason": str(exc)[:512],
            }))
            failures.append({"itemIdentifier": record.get("messageId", "")})
    return {"batchItemFailures": failures}
