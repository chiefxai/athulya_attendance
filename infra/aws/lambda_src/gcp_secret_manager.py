"""Fetch GCP Secret Manager values from AWS Lambda without long-lived keys."""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.exceptions import ClientError

_access_token = None
_access_token_expires_at = 0
_secret_cache = {}


def _request(url, data=None, headers=None, timeout=10, error_name="google_api"):
    request = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        # Google STS error descriptions explain malformed signed-token requests.
        # Log only the bounded, sanitized description, never the raw body.
        detail = ""
        if error_name == "google_sts_token_exchange":
            try:
                payload = json.loads(exc.read(4096).decode("utf-8"))
                description = payload.get("error_description", "")
                if isinstance(description, str):
                    detail = re.sub(r"[^A-Za-z0-9 _.:/-]", "", description)[:120]
            except (UnicodeDecodeError, json.JSONDecodeError):
                pass
        suffix = f"_{detail}" if detail else ""
        raise RuntimeError(f"{error_name}_http_{exc.code}{suffix}") from None
    except (urllib.error.URLError, TimeoutError) as exc:
        raise RuntimeError("google_api_unavailable") from None


def _google_access_token():
    global _access_token, _access_token_expires_at
    now = time.monotonic()
    if _access_token and _access_token_expires_at > now + 60:
        return _access_token

    audience = os.environ["GCP_WIF_AUDIENCE"]
    region = os.environ["AWS_REGION"]
    host = f"sts.{region}.amazonaws.com"
    signed_request = AWSRequest(
        method="POST",
        url=f"https://{host}/?Action=GetCallerIdentity&Version=2011-06-15",
        headers={"host": host, "x-goog-cloud-target-resource": audience},
    )
    credentials = boto3.Session().get_credentials()
    if credentials is None:
        raise RuntimeError("aws_lambda_role_credentials_unavailable")
    # Validate the Lambda execution-role credentials directly with AWS before
    # asking Google STS to replay the signed request. This distinguishes bad or
    # expired AWS credentials from a malformed WIF subject token without ever
    # logging credential material or identity details.
    try:
        boto3.client("sts", region_name=region).get_caller_identity()
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "unknown")
        safe_code = re.sub(r"[^A-Za-z0-9_-]", "", code)[:48] or "unknown"
        raise RuntimeError(f"aws_sts_credentials_check_failed_{safe_code}") from None
    SigV4Auth(credentials.get_frozen_credentials(), "sts", region).add_auth(signed_request)
    subject_token = json.dumps({
        "url": signed_request.url,
        # The method is part of the SigV4 request identity; it must match
        # the exact method that was signed above.
        "method": signed_request.method,
        "headers": [{"key": key, "value": value} for key, value in signed_request.headers.items()],
    }, separators=(",", ":"))
    exchange = urllib.parse.urlencode({
        "audience": audience,
        "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
        "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
        "scope": "https://www.googleapis.com/auth/cloud-platform",
        "subject_token_type": "urn:ietf:params:aws:token-type:aws4_request",
        "subject_token": subject_token,
    }).encode("utf-8")
    result = _request(
        "https://sts.googleapis.com/v1/token",
        data=exchange,
        headers={"content-type": "application/x-www-form-urlencoded"},
        error_name="google_sts_token_exchange",
    )
    _access_token = result["access_token"]
    _access_token_expires_at = now + int(result.get("expires_in", 3600))
    return _access_token


def get_secret(secret_id):
    """Return a UTF-8 Secret Manager value, caching it briefly in warm Lambdas."""
    if not secret_id:
        raise RuntimeError("gcp_secret_id_not_configured")
    cached = _secret_cache.get(secret_id)
    if cached and cached[0] > time.monotonic():
        return cached[1]
    project_id = os.environ["GCP_PROJECT_ID"]
    path = urllib.parse.quote(secret_id, safe="")
    result = _request(
        f"https://secretmanager.googleapis.com/v1/projects/{project_id}/secrets/{path}/versions/latest:access",
        headers={"authorization": f"Bearer {_google_access_token()}"},
        error_name="google_secret_manager_access",
    )
    value = base64.b64decode(result["payload"]["data"], validate=True).decode("utf-8")
    if not value:
        raise RuntimeError("gcp_secret_value_empty")
    _secret_cache[secret_id] = (time.monotonic() + 300, value)
    return value
