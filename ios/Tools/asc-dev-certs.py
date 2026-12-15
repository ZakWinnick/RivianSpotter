#!/usr/bin/env python3
"""Keeps CI from piling up Apple Development certificates.

Each TestFlight run signs on a fresh Mac, so automatic signing creates a new
Apple Development certificate whose private key is thrown away with the runner.
Apple caps how many an account can hold, so CI revokes the one it made.

  asc-dev-certs.py snapshot <file>    record the development certificates that exist now
  asc-dev-certs.py revoke-new <file> <identities>
                                      revoke development certificates created since the
                                      snapshot whose SHA-1 is in <identities>, the runner
                                      keychain's signing identities (one hash per line)

Reads ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH from the environment.
A certificate is revoked only when it is new since the snapshot AND its private key is
in this runner's keychain, so certificates made by Macs or other clients are never touched.
"""
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

import jwt

API = "https://api.appstoreconnect.apple.com/v1/certificates"
DEV_TYPES = {"DEVELOPMENT", "IOS_DEVELOPMENT"}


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
    url = API + "?limit=200&fields[certificates]=name,displayName,certificateType,certificateContent"
    certs = []
    while url:
        page = request("GET", url)
        certs += page.get("data", [])
        url = (page.get("links") or {}).get("next")
    return [c for c in certs if c["attributes"].get("certificateType") in DEV_TYPES]


def sha1(cert):
    content = cert["attributes"].get("certificateContent")
    return hashlib.sha1(base64.b64decode(content)).hexdigest().upper() if content else None


def main():
    if not ((len(sys.argv) == 3 and sys.argv[1] == "snapshot") or (len(sys.argv) == 4 and sys.argv[1] == "revoke-new")):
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
    try:
        with open(sys.argv[3]) as f:
            mine = {line.strip().upper() for line in f if line.strip()}
    except OSError:
        mine = set()
    new = [c for c in dev_certs() if c["id"] not in before]
    for c in new:
        if sha1(c) not in mine:
            print(f"Leaving {c['id']}: its key is not in this runner's keychain")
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
