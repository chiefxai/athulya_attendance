#!/usr/bin/env python3
"""Verify public Vercel frontends and same-origin authentication API routing."""
import json
import sys
import urllib.error
import urllib.request


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "attendance-dev-cutover/1", "Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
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
        status, headers, body = fetch(origin + "/")
        if status != 200 or not headers.get("x-vercel-id") or b"/assets/" not in body:
            raise ValueError(f"{host}: Vercel frontend or TLS not verified")
        if environment == "prod":
            status, headers, body = fetch(origin + "/release-environment.json")
            if status != 200 or not headers.get("x-vercel-id"):
                raise ValueError("Production release identity missing")
            marker = json.loads(body)
            if marker.get("environment") != "prod" or marker.get("apiGateway") != expected_gateway:
                raise ValueError("Production frontend does not target the expected Production API Gateway")
        status, headers, body = fetch(origin + "/api/auth/me")
        if status != 401 or "application/json" not in headers.get("Content-Type", "").lower():
            raise ValueError(f"{host}: expected unauthenticated JSON response from /api/auth/me")
        data = json.loads(body)
        if not isinstance(data, dict) or data.get("error") != "Sign-in required.":
            raise ValueError(f"{host}: unexpected auth response")
        print(f"Verified {host}: Vercel frontend and auth API")


if __name__ == "__main__":
    verify(*sys.argv[1:])
