#!/usr/bin/env python3
"""P5 smoke: free quota → checkout test path → pages granted; ledger cost fields."""

from __future__ import annotations

import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "http://localhost:3000"
ROOT = Path(__file__).resolve().parents[1]


def http_json(method: str, url: str, *, data=None, headers=None):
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
            payload = {"raw": raw.decode("utf-8", errors="replace")}
        return e.code, payload


def session_cookie(email: str | None = None) -> tuple[str, str]:
    email = email or f"p5smoke{int(time.time())}@example.com"
    password = "testpass12"
    st, data = http_json(
        "POST",
        f"{BASE}/api/auth/signup",
        data={"email": email, "password": password, "name": "P5", "orgName": "P5 Org"},
    )
    if st not in (200, 201):
        raise SystemExit(f"signup failed {st} {data}")

    jar: dict[str, str] = {}
    with urllib.request.urlopen(f"{BASE}/api/auth/csrf", timeout=30) as resp:
        for k, v in resp.headers.items():
            if k.lower() == "set-cookie":
                name = v.split("=", 1)[0]
                val = v.split(";", 1)[0].split("=", 1)[1]
                jar[name] = val
        csrf = json.loads(resp.read())["csrfToken"]

    body = urllib.parse.urlencode(
        {"csrfToken": csrf, "email": email, "password": password, "json": "true"}
    ).encode()
    cookie_hdr = "; ".join(f"{k}={v}" for k, v in jar.items())
    req = urllib.request.Request(
        f"{BASE}/api/auth/callback/credentials",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded", "Cookie": cookie_hdr},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        for k, v in resp.headers.items():
            if k.lower() == "set-cookie":
                name = v.split("=", 1)[0]
                val = v.split(";", 1)[0].split("=", 1)[1]
                jar[name] = val
    return "; ".join(f"{k}={v}" for k, v in jar.items()), email


def exhaust_free(email: str) -> None:
    """Set freeJobsUsed=7 via psql so next upload hits QUOTA_EXCEEDED."""
    url = os.environ.get("DATABASE_URL", "")
    if not url:
        env_path = ROOT / ".env"
        for line in env_path.read_text().splitlines():
            if line.startswith("DATABASE_URL="):
                url = line.split("=", 1)[1].strip().strip('"')
                break
    # strip prisma query params for psql
    psql_url = url.split("?")[0]
    sql = f"""UPDATE "User" SET "freeJobsUsed" = 7 WHERE email = '{email}';"""
    subprocess.check_call(["psql", psql_url, "-c", sql], stdout=subprocess.DEVNULL)


def main() -> int:
    # --- free exhausted → 402 + checkout hint ---
    cookie_free, email_free = session_cookie()
    exhaust_free(email_free)
    pdf = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n"
    boundary = "----p5bound"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="x.pdf"\r\n'
        f"Content-Type: application/pdf\r\n\r\n"
    ).encode() + pdf + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"{BASE}/api/jobs",
        data=body,
        headers={
            "Cookie": cookie_free,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=30)
        print("FAIL expected 402 on exhausted free")
        return 1
    except urllib.error.HTTPError as e:
        payload = json.loads(e.read())
        err_code = payload.get("error", {}).get("code")
        if e.code != 402 or err_code not in ("INSUFFICIENT_QUOTA", "QUOTA_EXCEEDED"):
            print("FAIL free exhaust", e.code, payload)
            return 1
        if not payload.get("error", {}).get("checkout"):
            print("FAIL missing checkout flag", payload)
            return 1
        print("free exhausted → 402 checkout OK")

    # --- test checkout activates pages ---
    cookie, _email = session_cookie()
    headers = {"Cookie": cookie}

    st, status = http_json("GET", f"{BASE}/api/billing/status", headers=headers)
    if st != 200:
        print("FAIL billing status", st, status)
        return 1
    print("quota before:", status.get("quota"))

    st, plans = http_json("GET", f"{BASE}/api/billing/plans", headers=headers)
    assert st == 200 and any(p["code"] == "starter" for p in plans["plans"])

    st, checkout = http_json(
        "POST",
        f"{BASE}/api/billing/checkout",
        headers=headers,
        data={"plan_code": "starter"},
    )
    if st != 201:
        print("FAIL checkout", st, checkout)
        return 1
    order_id = checkout["checkout"]["order_id"]
    assert checkout["checkout"]["test_mode"] is True
    print("test order:", order_id, "pages", checkout["checkout"]["pages_granted"])

    st, conf = http_json(
        "POST",
        f"{BASE}/api/billing/confirm",
        headers=headers,
        data={"order_id": order_id},
    )
    if st != 200:
        print("FAIL confirm", st, conf)
        return 1
    pages = conf["subscription"]["pages_remaining"]
    if pages != 100:
        print("FAIL expected 100 pages, got", pages)
        return 1
    print("activated starter pages:", pages)

    st, after = http_json("GET", f"{BASE}/api/billing/status", headers=headers)
    q = after.get("quota") or {}
    if q.get("mode") != "paid_pages" or (q.get("pages_remaining") or 0) < 1:
        print("FAIL quota not paid after confirm", q)
        return 1

    st, usage = http_json("GET", f"{BASE}/api/v1/usage", headers=headers)
    if st != 200:
        print("FAIL usage", st, usage)
        return 1
    assert "total_cost_inr_estimate" in (usage.get("usage") or {})

    print("OK: P5 free→checkout, test pack activation, ledger cost field")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
