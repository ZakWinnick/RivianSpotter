#!/usr/bin/env python3
"""Keeps CI from piling up Apple Development certificates.

Each TestFlight run signs on a fresh Mac, so automatic signing creates a new
Apple Development certificate whose private key is thrown away with the runner.
Apple caps how many an account can hold, so CI revokes the one it made.

  asc-dev-certs.py snapshot <file>    record the development certificates that exist now
  asc-dev-certs.py revoke-new <file>  revoke development certificates created since the
                                      snapshot that were made through the API key

Reads ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH from the environment.
Never touches a certificate that was in the snapshot, or one not named "Created via API".
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

import jwt

API = "https://api.appstoreconnect.apple.com/v1/certificates"
DEV_TYPES = {"DEVELOPMENT", "IOS_DEVELOPMENT"}
CI_NAME = "Created via API"


def token():
    with open(os.environ["ASC_KEY_PATH"]) as f:
        key = f.read()
    now = int(time.time())
    return jwt.encode(
        {"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 600, "aud": "appstoreconnect-v1"},
        key,
        algorithm="ES256",
        headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"},
    )


def request(method, url):
    req = urllib.request.Request(url, method=method, headers={"Authorization": "Bearer " + token()})
    with urllib.request.urlopen(req, timeout=30) as resp:
        body = resp.read()
    return json.loads(body) if body else None


def dev_certs():
    url = API + "?limit=200&fields[certificates]=name,displayName,certificateType,expirationDate"
    certs = []
    while url:
        page = request("GET", url)
        certs += page.get("data", [])
        url = (page.get("links") or {}).get("next")
    return [c for c in certs if c["attributes"].get("certificateType") in DEV_TYPES]


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in ("snapshot", "revoke-new"):
        sys.exit(__doc__)
    command, path = sys.argv[1], sys.argv[2]
    if command == "snapshot":
        ids = sorted(c["id"] for c in dev_certs())
        with open(path, "w") as f:
            json.dump(ids, f)
        print(f"{len(ids)} development certificates before the build")
        return
    if not os.path.exists(path):
        print("No snapshot from before the build, so nothing is revoked.")
        return
    with open(path) as f:
        before = set(json.load(f))
    new = [c for c in dev_certs() if c["id"] not in before]
    for c in new:
        attrs = c["attributes"]
        label = attrs.get("displayName") or attrs.get("name") or ""
        if label != CI_NAME:
            print(f"Leaving {c['id']} ({label!r}): not made by this run's API key")
            continue
        try:
            request("DELETE", f"{API}/{c['id']}")
            print(f"Revoked {c['id']}, the development certificate this run created")
        except urllib.error.HTTPError as e:
            print(f"::warning::Could not revoke {c['id']}: HTTP {e.code}")
    if not new:
        print("This run created no development certificate.")


if __name__ == "__main__":
    main()
