#!/usr/bin/env python3
"""Verify public Vercel frontends and same-origin authentication API routing."""
import json
import os
import sys
import urllib.error
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(url, bypass=None):
    headers = {"User-Agent": "attendance-frontend-cutover/1", "Cache-Control": "no-cache"}
    if bypass:
        headers["x-vercel-protection-bypass"] = bypass
    request = urllib.request.Request(url, headers=headers)
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(request, timeout=20) as response:
            return response.status, response.headers, response.read(200000)
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read(200000)


def verify(environment="dev", expected_gateway=None, production_domain=None):
    if environment not in ("dev", "prod"):
        raise ValueError("Unknown environment")
    if environment == "prod" and (not expected_gateway or production_domain != "athulya.elvoryx.in"):
        raise ValueError("Explicit Production hostname and gateway required")
    hosts = ("preview.athulya.elvoryx.in", "dev.calls.elvoryx.in") if environment == "dev" else (production_domain,)
    for host in hosts:
        origin = "https://" + host
        # Preview may deliberately require Vercel authentication. Never bypass
        # the public Dev/Production hostname when checking the cutover.
        bypass = os.environ.get("VERCEL_DEV_AUTOMATION_BYPASS_SECRET") if host == "preview.athulya.elvoryx.in" else None
        status, headers, body = fetch(origin + "/", bypass)
        served_by_vercel = bool(headers.get("x-vercel-id"))
        has_assets = b"/assets/" in body
        if status != 200 or not served_by_vercel or not has_assets:
            hint = " Configure VERCEL_DEV_AUTOMATION_BYPASS_SECRET if Preview is protected." if host == "preview.athulya.elvoryx.in" and status in (401, 403) else ""
            raise ValueError(f"{host}: frontend verification failed (HTTP {status}, Vercel={served_by_vercel}, Vite assets={has_assets}).{hint}")
        if environment == "prod":
            status, headers, body = fetch(origin + "/release-environment.json")
            if status != 200 or not headers.get("x-vercel-id"):
                raise ValueError("Production release identity missing")
            marker = json.loads(body)
            if marker.get("environment") != "prod" or marker.get("apiGateway") != expected_gateway:
                raise ValueError("Production frontend does not target the expected Production API Gateway")
        status, headers, body = fetch(origin + "/api/auth/me", bypass)
        if status != 401 or "application/json" not in headers.get("Content-Type", "").lower():
            raise ValueError(f"{host}: expected unauthenticated JSON response from /api/auth/me; received HTTP {status}, content type {headers.get('Content-Type', 'missing')}")
        data = json.loads(body)
        if not isinstance(data, dict) or data.get("error") != "Sign-in required.":
            raise ValueError(f"{host}: unexpected auth response")
        print(f"Verified {host}: Vercel frontend and auth API")


if __name__ == "__main__":
    verify(*sys.argv[1:])
