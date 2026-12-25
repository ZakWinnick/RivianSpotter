#!/usr/bin/env python3
"""Shows what Apple has on file for the winnick.io app IDs: capabilities, and the app groups a new profile gets.

To see the groups it makes a throwaway App Store profile for each app ID, reads it and deletes it.
Reads ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH from the environment.
"""
import base64, json, os, plistlib, re, time, urllib.error, urllib.request
import jwt

API = "https://api.appstoreconnect.apple.com/v1/"
key = open(os.environ["ASC_KEY_PATH"]).read()

def call(method, path, body=None):
    now = int(time.time())
    t = jwt.encode({"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 600, "aud": "appstoreconnect-v1"}, key, algorithm="ES256", headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"})
    r = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body else None, headers={"Authorization": "Bearer " + t, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            d = resp.read()
            return json.loads(d) if d else {}
    except urllib.error.HTTPError as e:
        print("  ", method, path.split("?")[0], "HTTP", e.code, [x.get("detail") for x in json.loads(e.read() or b"{}").get("errors", [])])

def entitlements(profile):
    raw = base64.b64decode(profile["attributes"]["profileContent"])
    return plistlib.loads(re.search(rb"<\?xml.*?</plist>", raw, re.S).group(0))["Entitlements"]

app = call("GET", "apps?filter[bundleId]=io.winnick.app&fields[apps]=name,bundleId")["data"]
for a in app:
    print(a["attributes"]["name"], a["attributes"]["bundleId"])
    r = call("GET", f"builds?filter[app]={a['id']}&include=preReleaseVersion,buildBetaDetail&limit=20&sort=-uploadedDate") or {"data": []}
    inc = {(x["type"], x["id"]): x["attributes"] for x in r.get("included", [])}
    for b in r["data"]:
        rel = lambda k: inc.get((lambda d: (d["type"], d["id"]) if d else None)(b["relationships"][k].get("data")), {})
        print("   build", b["attributes"]["version"], rel("preReleaseVersion").get("platform"), b["attributes"]["processingState"], rel("buildBetaDetail").get("internalBuildState"))
    for g in (call("GET", f"apps/{a['id']}/betaGroups") or {"data": []})["data"]:
        n = (call("GET", f"betaGroups/{g['id']}/betaTesters?limit=200&fields[betaTesters]=state") or {"data": []})["data"]
        x = g["attributes"]
        print("   group:", x["name"], "internal" if x["isInternalGroup"] else "external", "all builds" if x.get("hasAccessToAllBuilds") else "chosen builds", len(n), "testers")
    if not app: print("no listing")
for a in app:
    for kind in ("betaFeedbackCrashSubmissions", "betaFeedbackScreenshotSubmissions"):
        r = call("GET", f"apps/{a['id']}/{kind}?limit=10&sort=-createdDate") or {"data": []}
        print(kind, len(r["data"]))
        for f in r["data"]:
            x = f["attributes"]
            print("  ", x.get("createdDate"), x.get("deviceModel"), x.get("osVersion"), x.get("appPlatform"))
            if kind.startswith("betaFeedbackCrash"):
                log = call("GET", f"betaFeedbackCrashSubmissions/{f['id']}/crashLog")
                t = ((log or {}).get("data") or {}).get("attributes", {}).get("logText") or ""
                print("CRASHLOG", len(t)); print("\n".join(l[:220] for l in t.splitlines()[:140]))
certs = [c for c in call("GET", "certificates?limit=200&fields[certificates]=certificateType,name")["data"] if c["attributes"]["certificateType"] in ("DISTRIBUTION", "IOS_DISTRIBUTION")]
print(len(certs), "distribution certificates")
for b in call("GET", "bundleIds?filter[identifier]=io.winnick.app&limit=50")["data"]:
    name = b["attributes"]["identifier"]
    print(name, b["attributes"]["platform"])
    print("   capabilities:", [c["attributes"]["capabilityType"] for c in call("GET", f"bundleIds/{b['id']}/bundleIdCapabilities")["data"]])
    for p in (call("GET", f"bundleIds/{b['id']}/profiles?limit=50") or {}).get("data", []):
        a = p["attributes"]
        print("   profile:", a["profileType"], a["profileState"], a["createdDate"], entitlements(p).get("com.apple.security.application-groups"))
    if certs:
        p = call("POST", "profiles", {"data": {"type": "profiles", "attributes": {"name": f"check {int(time.time())}", "profileType": "IOS_APP_STORE"}, "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": b["id"]}}, "certificates": {"data": [{"type": "certificates", "id": certs[0]["id"]}]}}}})
        if p:
            print("   a new profile gets groups:", entitlements(p["data"]).get("com.apple.security.application-groups"))
            call("DELETE", "profiles/" + p["data"]["id"])
