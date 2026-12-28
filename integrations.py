"""Tenant-bound notifications. Only deployment configuration supplies destinations."""
import hashlib
import hmac
import json
import os
import re
import smtplib
import ssl
import time
from email.message import EmailMessage
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, StrictBool

from core import audit, db, require, stamp
from redaction import redact

router = APIRouter(prefix="/api/integrations")

PROVIDERS = ("github", "jira", "slack", "discord", "smtp", "webhook")


def _post(url, payload, *, headers=None, auth=None):
    target = urlsplit(url)
    if target.scheme != "https" or not target.hostname or target.username is not None:
        raise ValueError("HTTPS destination required")
    # Do not pass tokens through proxy environment variables or HTTP redirects.
    with httpx.Client(timeout=8, follow_redirects=False, trust_env=False) as client:
        with client.stream("POST", url, content=payload, headers={
            "Content-Type": "application/json", **(headers or {})
        }, auth=auth) as response:
            if not 200 <= response.status_code < 300:
                raise RuntimeError("Delivery rejected")


def _encode(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()


def _deliver(provider, cfg, event):
    """Perform one attempt. Exceptions may contain credentials and must stay private."""
    if provider == "webhook":
        body = _encode(event)
        stamp = str(int(time.time()))
        secret = cfg["secret"].encode()
        if len(secret) < 32:
            raise ValueError("Webhook key too short")
        signature = hmac.new(secret, stamp.encode() + b"." + body, hashlib.sha256)
        return _post(cfg["url"], body, headers={
            "X-Sentinel-Timestamp": stamp,
            "X-Sentinel-Signature": "sha256=" + signature.hexdigest(),
        })

    title = f"SentinelAI | #{event['id']} | {event['title']}"
    message = title + "\n" + event["message"]
    if provider == "github":
        repo = cfg["repo"]
        if not re.fullmatch(r"[\w-]+/[\w.-]+", repo) or repo.split("/")[1] in (".", ".."):
            raise ValueError("Invalid repository")
        _post(f"https://api.github.com/repos/{repo}/issues",
              _encode({"title": title, "body": message}),
              headers={"Authorization": "Bearer " + cfg["token"]})
    elif provider == "jira":
        _post(cfg["url"].rstrip("/") + "/rest/api/3/issue", _encode({"fields": {
            "project": {"key": cfg["project"]},
            "issuetype": {"name": cfg.get("issue_type", "Task")},
            "summary": title,
            "description": {"type": "doc", "version": 1, "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": message}]}
            ]},
        }}), auth=(cfg["email"], cfg["token"]))
    elif provider == "discord":
        _post(cfg["url"], _encode({"content": message, "allowed_mentions": {"parse": []}}))
    elif provider == "slack":
        _post(cfg["url"], _encode({"text": message, "mrkdwn": False,
                                   "unfurl_links": False, "unfurl_media": False}))
    elif provider == "smtp":
        mail = EmailMessage()
        mail["Subject"], mail["From"], mail["To"] = title, cfg["from"], cfg["to"]
        mail.set_content(message)
        with smtplib.SMTP(cfg["host"], int(cfg.get("port", 587)), timeout=8) as client:
            client.starttls(context=ssl.create_default_context())
            if cfg.get("username"):
                client.login(cfg["username"], cfg["password"])
            client.send_message(mail)
    else:
        raise ValueError("Unknown integration")


def init(c):
    c.execute("""CREATE TABLE IF NOT EXISTS integrations(
        org INTEGER REFERENCES orgs(id) ON DELETE CASCADE,
        provider TEXT NOT NULL, PRIMARY KEY(org,provider))""")
    c.execute("""CREATE TABLE IF NOT EXISTS outbox(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        org INTEGER REFERENCES orgs(id) ON DELETE CASCADE, provider TEXT NOT NULL,
        title TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
        status TEXT NOT NULL, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0)""")
    c.execute("CREATE INDEX IF NOT EXISTS deliveries ON outbox(status,due)")
    c.execute("CREATE INDEX IF NOT EXISTS history ON outbox(org,id)")


def _configured(org):
    try:
        data = json.loads(os.environ.get("SENTINEL_INTEGRATIONS", "{}")).get(str(org), {})
        return {k: v for k, v in data.items()
                if k in PROVIDERS and isinstance(v, dict) and v}
    except (ValueError, AttributeError):
        return {}


def _enabled(c, org):
    return {r["provider"] for r in c.execute(
        "SELECT provider FROM integrations WHERE org=?", (org,))}


def notify(c, org, title, message):
    """Write in the incident transaction. No network I/O."""
    title = " ".join(redact(title).split())[:160]
    message = redact(message)[:1500]
    created = stamp()
    targets = _enabled(c, org) & _configured(org).keys()
    c.executemany("""INSERT INTO outbox(org,provider,title,message,created_at,status,due)
                     VALUES(?,?,?,?,?,?,?)""",
                  [(org, p, title, message, created, "local" if p == "local" else "pending",
                    int(time.time()))
                   for p in ["local", *sorted(targets)]])


def purge(c, org, cutoff):
    c.execute("DELETE FROM outbox WHERE org=? AND created_at<?", (org, cutoff))


@router.get("")
def settings(u=Depends(require("admin"))):
    org = u["org"]
    with db() as c:
        configured, enabled = _configured(org), _enabled(c, org)
        rows = c.execute("""SELECT id,provider,title,message,created_at,status,attempts
                            FROM outbox WHERE org=? ORDER BY id DESC LIMIT 50""", (org,))
        return {"providers": [{"name": p, "configured": p in configured,
                               "enabled": p in enabled} for p in PROVIDERS],
                "outbox": [dict(r) for r in rows]}


class Toggle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool


@router.patch("/{provider}")
def toggle(provider: str, body: Toggle, u=Depends(require("admin"))):
    org = u["org"]
    if provider not in PROVIDERS:
        raise HTTPException(404, "Unknown integration")
    with db() as c:
        if body.enabled:
            if provider not in _configured(org):
                raise HTTPException(409, "Operator configuration required")
            c.execute("INSERT OR IGNORE INTO integrations VALUES(?,?)", (org, provider))
        else:
            c.execute("DELETE FROM integrations WHERE org=? AND provider=?", (org, provider))
            c.execute("""UPDATE outbox SET status='cancelled'
                         WHERE org=? AND provider=? AND status IN ('pending','sending')""",
                      (org, provider))
        audit(c, u, "integration.enabled" if body.enabled else "integration.disabled", provider)
    return {"enabled": body.enabled}


@router.post("/{delivery_id}/retry")
def retry(delivery_id: int, u=Depends(require("admin"))):
    org = u["org"]
    with db() as c:
        row = c.execute("SELECT provider FROM outbox WHERE org=? AND id=? AND status='failed'",
                        (org, delivery_id)).fetchone()
        if not row:
            raise HTTPException(404, "Failed delivery not found")
        if row["provider"] not in _enabled(c, org) & _configured(org).keys():
            raise HTTPException(409, "Enable the integration first")
        c.execute("""UPDATE outbox SET status='pending',attempts=0,due=0
                     WHERE id=? AND org=? AND status='failed'""", (delivery_id, org))
        audit(c, u, "integration.retry", str(delivery_id))
    return {"status": "pending"}


def tick():
    # A single atomic SQLite update claims a job, including abandoned leases.
    for _ in range(10):
        now = int(time.time())
        with db() as c:
            row = c.execute("""UPDATE outbox SET status='sending', attempts=attempts+1, due=?
                WHERE id=(SELECT id FROM outbox WHERE status IN ('pending','sending')
                          AND due<=? ORDER BY due,id LIMIT 1)
                RETURNING *""", (now + 120, now)).fetchone()
            if row is None:
                return
            org, provider = row["org"], row["provider"]
            cfg = _configured(org).get(provider) if provider in _enabled(c, org) else None

        # Never hold a database transaction while contacting a provider.
        attempt = row["attempts"]
        status, due = "cancelled", 0
        if cfg:
            try:
                _deliver(provider, cfg, {k: row[k] for k in ("id", "title", "message", "created_at")})
                status = "delivered"
            except Exception:
                # Never store upstream exception text, request URLs or tokens.
                status = "failed" if attempt >= 5 else "pending"
                due = int(time.time()) + 30 * 2 ** min(attempt - 1, 4)
        with db() as c:
            c.execute("""UPDATE outbox SET status=?,due=?
                         WHERE org=? AND id=? AND status='sending' AND attempts=?""",
                      (status, due, org, row["id"], attempt))
