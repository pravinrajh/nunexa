#!/usr/bin/env python3
"""P6 smoke: file sniff reject, stuck sweeper, retention purge."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "http://localhost:3000"
ROOT = Path(__file__).resolve().parents[1]


def load_secret() -> str:
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("INTERNAL_JOB_EVENT_SECRET=") or line.startswith("INTERNAL_SERVICE_SECRET="):
            return line.split("=", 1)[1].strip().strip('"')
    return os.environ.get("INTERNAL_JOB_EVENT_SECRET", "")


def http_json(method, url, *, data=None, headers=None):
    hdrs = dict(headers or {})
    body = None
    if data is not None:
        body = json.dumps(data).encode()
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=body, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            payload = {"raw": raw.decode(errors="replace")}
        return e.code, payload


def session_cookie() -> str:
    email = f"p6smoke{int(time.time())}@example.com"
    password = "testpass12"
    st, data = http_json(
        "POST",
        f"{BASE}/api/auth/signup",
        data={"email": email, "password": password, "name": "P6", "orgName": "P6 Org"},
    )
    if st not in (200, 201):
        raise SystemExit(f"signup {st} {data}")
    jar = {}
    with urllib.request.urlopen(f"{BASE}/api/auth/csrf") as resp:
        for k, v in resp.headers.items():
            if k.lower() == "set-cookie":
                jar[v.split("=", 1)[0]] = v.split(";", 1)[0].split("=", 1)[1]
        csrf = json.loads(resp.read())["csrfToken"]
    body = urllib.parse.urlencode(
        {"csrfToken": csrf, "email": email, "password": password, "json": "true"}
    ).encode()
    req = urllib.request.Request(
        f"{BASE}/api/auth/callback/credentials",
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": "; ".join(f"{k}={v}" for k, v in jar.items()),
        },
    )
    with urllib.request.urlopen(req) as resp:
        for k, v in resp.headers.items():
            if k.lower() == "set-cookie":
                jar[v.split("=", 1)[0]] = v.split(";", 1)[0].split("=", 1)[1]
    return "; ".join(f"{k}={v}" for k, v in jar.items())


def main() -> int:
    cookie = session_cookie()
    # Reject non-PDF masquerading as PDF
    fake = b"not-a-real-file-content!!!!"
    boundary = "----p6"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="evil.pdf"\r\n'
        f"Content-Type: application/pdf\r\n\r\n"
    ).encode() + fake + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"{BASE}/api/jobs",
        data=body,
        method="POST",
        headers={
            "Cookie": cookie,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
    )
    try:
        urllib.request.urlopen(req)
        print("FAIL expected sniff reject")
        return 1
    except urllib.error.HTTPError as e:
        payload = json.loads(e.read())
        if e.code != 400 or payload.get("error", {}).get("code") != "UNSUPPORTED_TYPE":
            print("FAIL sniff", e.code, payload)
            return 1
        print("file sniff reject OK")

    secret = load_secret()
    import subprocess

    dburl = ""
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("DATABASE_URL="):
            dburl = line.split("=", 1)[1].strip().strip('"').split("?")[0]
            break

    # Plant stuck job (DB-local NOW() - 2h) then sweep
    job_id = f"stuckp6{int(time.time())}"
    sql = f"""
    INSERT INTO "Job" (id, "organizationId", channel, mode, "fileName", "fileSize", "mimeType",
      "storageKey", status, stage, "createdAt")
    SELECT '{job_id}', id, 'b2c', 'selected_fields', 'stuck.pdf', 1, 'application/pdf',
      'x', 'processing', 'classifying', NOW() - INTERVAL '2 hours'
    FROM "Organization" ORDER BY "createdAt" DESC LIMIT 1;
    """
    subprocess.check_call(["psql", dburl, "-c", sql], stdout=subprocess.DEVNULL)
    st, sweep = http_json(
        "POST",
        f"{BASE}/api/internal/ops",
        headers={"X-Internal-Secret": secret},
        data={"actions": ["sweep"], "stuck_minutes": 30},
    )
    if st != 200 or (sweep.get("sweep") or {}).get("updated", 0) < 1:
        print("FAIL sweeper", st, sweep)
        return 1
    print("stuck sweeper OK:", sweep["sweep"])

    # Retention: plant completed job with past retentionUntil
    sql2 = f"""
    INSERT INTO "Job" (id, "organizationId", channel, mode, "fileName", "fileSize", "mimeType",
      "storageKey", status, stage, "extractedJson", "retentionUntil", "completedAt", "createdAt")
    SELECT 'retp6{int(time.time())}', id, 'b2c', 'selected_fields', 'old.pdf', 1, 'application/pdf',
      'y', 'completed', 'done', '{{"a":1}}', NOW() - INTERVAL '1 day', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days'
    FROM "Organization" WHERE name = 'P6 Org' ORDER BY "createdAt" DESC LIMIT 1;
    """
    subprocess.check_call(["psql", dburl, "-c", sql2], stdout=subprocess.DEVNULL)
    st, ret = http_json(
        "POST",
        f"{BASE}/api/internal/ops",
        headers={"X-Internal-Secret": secret},
        data={"actions": ["retention"]},
    )
    if st != 200 or (ret.get("retention") or {}).get("purged", 0) < 1:
        print("FAIL retention", st, ret)
        return 1
    print("retention purge OK:", ret["retention"])

    print("OK: P6 sniff + sweeper + retention")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
