"""Tenant-scoped event pipeline, incident workflow and sandboxed runbooks."""
from collections import defaultdict
from datetime import datetime, timedelta
import json
from statistics import mean
from typing import Literal
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator

from core import db, require, stamp, audit, quota, key_user
from engine import detect, fingerprint, local_choice, rank
from integrations import notify
from redaction import redact
from simulator import checkout, DEPENDENCIES, FAULTS

router = APIRouter(prefix="/api")
viewer = Depends(require("viewer"))
analyst = Depends(require("analyst"))
engineer = Depends(require("engineer"))


def init(c):
    c.executescript("""
    CREATE TABLE IF NOT EXISTS simulation(
      org INTEGER PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
      fault TEXT NOT NULL DEFAULT 'healthy', revision INTEGER DEFAULT 0,
      fail_verification INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS events(
      id INTEGER PRIMARY KEY, org INTEGER REFERENCES orgs(id) ON DELETE CASCADE,
      time TEXT, source TEXT, service TEXT, level TEXT, message TEXT,
      latency REAL, trace_id TEXT, span_id TEXT, parent_id TEXT, cpu REAL, memory REAL);
    CREATE INDEX IF NOT EXISTS by_event ON events(org,time DESC);
    CREATE INDEX IF NOT EXISTS by_trace ON events(org,trace_id);
    CREATE INDEX IF NOT EXISTS by_service ON events(org,source,service,id DESC);
    CREATE TABLE IF NOT EXISTS incidents(
      id INTEGER PRIMARY KEY AUTOINCREMENT, org INTEGER REFERENCES orgs(id) ON DELETE CASCADE,
      title TEXT, service TEXT, severity TEXT, status TEXT DEFAULT 'open',
      created_at TEXT, resolved_at TEXT, assignee TEXT, summary TEXT, confidence INTEGER,
      cause TEXT, recommendation TEXT, evidence TEXT, action TEXT DEFAULT 'none',
      source TEXT, cluster TEXT, occurrences INTEGER DEFAULT 1, trace_id TEXT,
      runbook TEXT, revision INTEGER, first_seen TEXT, last_seen TEXT, escalated_at TEXT);
    CREATE INDEX IF NOT EXISTS by_incident ON incidents(org,id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS active_cluster ON incidents(org,source,service,cluster)
       WHERE status!='resolved';
    CREATE TABLE IF NOT EXISTS timeline(
      id INTEGER PRIMARY KEY, incident INTEGER REFERENCES incidents(id) ON DELETE CASCADE,
      time TEXT, message TEXT);
    CREATE INDEX IF NOT EXISTS by_timeline ON timeline(incident,id);
    """)


def seed(c, org):
    if c.execute("INSERT OR IGNORE INTO simulation(org) VALUES (?)", (org,)).rowcount:
        now = datetime.fromisoformat(stamp())
        for i in reversed(range(24)):
            _store(c, org, "simulation", (now - timedelta(seconds=i * 10)).isoformat(),
                   _traffic("healthy", 1 + i % 4))


def purge(c, org, cutoff):
    c.execute("DELETE FROM events WHERE org=? AND time<?", (org, cutoff))
    c.execute("""DELETE FROM events WHERE org=? AND id <=
        (SELECT id FROM events WHERE org=? ORDER BY time DESC,id DESC LIMIT 1 OFFSET 100000)
        AND time>=?""", (org, org, cutoff))
    # Keep active recurring issues while expiring abandoned and resolved records.
    c.execute("DELETE FROM incidents WHERE org=? AND COALESCE(resolved_at,last_seen)<?",
              (org, cutoff))


def _traffic(fault, count):
    return [e for _ in range(count) for e in checkout(fault)]


def _store(c, org, source, now, events):
    c.executemany("""INSERT INTO events(org,time,source,service,level,message,latency,
        trace_id,span_id,parent_id,cpu,memory) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
        [(org, now, source, e["service"], e["level"], e["message"], e["latency"],
          e["trace_id"], e.get("span_id"), e.get("parent_id"), e.get("cpu"), e.get("memory"))
         for e in events])


def _note(c, incident, message):
    c.execute("INSERT INTO timeline(incident,time,message) VALUES(?,?,?)",
              (incident, stamp(), message))
    c.execute("""DELETE FROM timeline WHERE incident=? AND id <= (
        SELECT id FROM timeline WHERE incident=? ORDER BY id DESC LIMIT 1 OFFSET 300)""",
        (incident, incident))


def _record(c, org, events, source, revision=None):
    now = stamp()
    baseline = {}
    for service in {e["service"] for e in events}:
        baseline[service] = [r[0] for r in c.execute("""SELECT latency FROM events
            WHERE org=? AND source=? AND service=? AND level='info'
            ORDER BY id DESC LIMIT 60""", (org, source, service))]
    _store(c, org, source, now, events)
    threshold = c.execute("SELECT threshold FROM orgs WHERE id=?", (org,)).fetchone()[0]
    ids = []
    for match in detect(events, baseline, threshold):
        sample, service = match["sample"], match["service"]
        cluster = fingerprint(sample["message"])
        existing = c.execute("""SELECT id FROM incidents WHERE org=? AND source=?
            AND service=? AND cluster=? AND status!='resolved'""",
            (org, source, service, cluster)).fetchone()
        if existing:
            ident = existing["id"]
            c.execute("""UPDATE incidents SET occurrences=occurrences+1,last_seen=?,revision=?
                         WHERE id=?""", (now, revision, ident))
            ids.append(ident)
            continue
        evidence = [f"{service} · {sample['message'][:300]}", *match["reasons"],
                    f"Trace {sample['trace_id']} at {now}"]
        result = rank(service, evidence)[0]
        latency, rate, _, _ = match["metrics"]
        severity = "P1" if rate >= 50 or latency >= 2500 else "P2"
        title = f"{service} · " + (FAULTS[result["runbook"]].signature if result["runbook"]
                                  else ("Error rate elevated" if rate else "Performance anomaly"))
        summary = " · ".join(match["reasons"])
        ident = c.execute("""INSERT INTO incidents(org,title,service,severity,created_at,
            summary,confidence,cause,recommendation,evidence,source,cluster,trace_id,runbook,
            revision,first_seen,last_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (org, title, service, severity, stamp(), summary, result["confidence"],
             result["cause"], result["recommendation"], json.dumps(evidence), source, cluster,
             sample["trace_id"], result["runbook"], revision, now, now)).lastrowid
        _note(c, ident, f"Detected from {source}. {summary}")
        notify(c, org, f"{severity} #{ident} opened · {title}", summary)
        ids.append(ident)
    return {"accepted": len(events), "incidents": ids}


def _escalate(c, org):
    now = datetime.fromisoformat(stamp())
    for row in c.execute("""SELECT * FROM incidents WHERE org=? AND status='open'
                            AND escalated_at IS NULL""", (org,)).fetchall():
        minutes = {"P0": 1, "P1": 5, "P2": 15, "P3": 60, "P4": 240}[row["severity"]]
        if now - datetime.fromisoformat(row["created_at"]) >= timedelta(minutes=minutes):
            severity = "P" + str(max(0, int(row["severity"][1]) - 1))
            c.execute("UPDATE incidents SET severity=?,escalated_at=? WHERE id=?",
                      (severity, stamp(), row["id"]))
            msg = f"Unacknowledged after {minutes} minutes. Escalated to {severity}."
            _note(c, row["id"], msg)
            notify(c, org, f"Escalation #{row['id']} · {row['title']}", msg)


def tick():
    with db() as c:
        orgs = [row[0] for row in c.execute("SELECT org FROM simulation")]
    for org in orgs:
        with db() as c:
            _lock(c)
            state = c.execute("SELECT * FROM simulation WHERE org=?", (org,)).fetchone()
            if state:
                _record(c, org, _traffic(state["fault"], 1), "simulation", state["revision"])
                _escalate(c, org)


def _lock(c):
    if not c.in_transaction:
        c.execute("BEGIN IMMEDIATE")


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)


class Simulation(Model):
    fault: Literal["healthy", "pool", "timeout", "memory", "latency", "inventory", "deploy", "dependency"]
    count: int = Field(4, ge=1, le=100)
    fail_verification: bool = False


@router.post("/simulate")
def simulate(data: Simulation, u=engineer):
    org = u["org"]
    quota(f"simulation:{org}", 60)
    with db() as c:
        revision = c.execute("""UPDATE simulation SET fault=?,revision=revision+1,
            fail_verification=? WHERE org=? RETURNING revision""",
            (data.fault, data.fail_verification, org)).fetchone()[0]
        for pending in c.execute("""SELECT id FROM incidents WHERE org=? AND source='simulation'
                                    AND action='pending'""", (org,)).fetchall():
            _note(c, pending["id"], "Simulation replaced. Previous approval request expired.")
        c.execute("""UPDATE incidents SET action='none' WHERE org=? AND source='simulation'
                     AND action='pending'""", (org,))
        audit(c, u, "simulation", f"{data.fault}, {data.count} checkouts")
        return _record(c, org, _traffic(data.fault, data.count), "simulation", revision)


ID = r"^[a-zA-Z0-9_.:-]+$"


class Event(Model):
    service: str = Field(min_length=1, max_length=64, pattern=ID)
    message: str = Field(min_length=1, max_length=2000)
    level: Literal["info", "warn", "error"] = "info"
    latency: float = Field(0, ge=0, le=3600000)
    trace_id: str = Field(default_factory=lambda: uuid.uuid4().hex, max_length=128, pattern=ID)
    span_id: str | None = Field(None, max_length=128, pattern=ID)
    parent_id: str | None = Field(None, max_length=128, pattern=ID)
    cpu: float | None = Field(None, ge=0, le=100)
    memory: float | None = Field(None, ge=0, le=100)

    @field_validator("trace_id", mode="before")
    @classmethod
    def default_trace(cls, value):
        return uuid.uuid4().hex if value == "" else value


class Batch(Model):
    events: list[Event] = Field(min_length=1, max_length=200)


@router.post("/ingest")
def ingest(data: Batch, u=Depends(key_user)):
    org = u["org"]
    free = u["plan"] == "free"
    if free and len(data.events) > 100:
        raise HTTPException(422, "Free plan accepts up to 100 events per batch")
    quota(f"ingest:{org}", 1000 if free else 3000, cost=len(data.events))
    rows = [redact(event.model_dump()) for event in data.events]
    with db() as c:
        _lock(c)
        return _record(c, org, rows, "ingest")


@router.get("/logs")
def logs(q: str = Query("", max_length=180), service: str = "", level: str = "",
         trace_id: str = "", limit: int = Query(250, ge=1, le=1000), u=analyst, source: str = ""):
    sql = """SELECT id,time,service,level,message,latency,trace_id,source,span_id,parent_id,cpu,memory
             FROM events WHERE org=?"""
    args = [u["org"]]
    for col, val in (("service", service), ("level", level), ("trace_id", trace_id), ("source", source)):
        if val:
            sql += f" AND {col}=?"
            args.append(val)
    if q:
        sql += " AND instr(lower(message),lower(?))>0"
        args.append(q)
    with db() as c:
        return [dict(r) for r in c.execute(sql + " ORDER BY time DESC,id DESC LIMIT ?", (*args, limit))]


@router.get("/traces/{trace_id}")
def trace(trace_id: str, u=analyst):
    return logs("", "", "", trace_id, 1000, u)


def _public(row, u):
    result = dict(row)
    for field in ["org", "cluster", "revision"]:
        result.pop(field)
    result["evidence"] = json.loads(result["evidence"])
    if u["role"] == "viewer":
        result["evidence"] = result["evidence"][1:-1]
        result.pop("trace_id")
    return result


def _metrics(c, org, source=""):
    rows = c.execute("""SELECT time,service,latency,level,cpu,memory FROM events WHERE org=? AND (?='' OR source=?)
                        ORDER BY time DESC,id DESC LIMIT 3000""", (org,source,source))
    series, latest = defaultdict(list), defaultdict(list)
    for r in rows:
        if len(series) < 60 or r["time"] in series:
            series[r["time"]].append(r)
        batch = latest[r["service"]]
        if not batch or batch[0]["time"] == r["time"]:
            batch.append(r)

    def aggregate(batch):
        return dict(requests=len(batch), errors=sum(r["level"] == "error" for r in batch),
                    latency=round(mean(r["latency"] for r in batch), 1))

    services = []
    for name in dict.fromkeys([*DEPENDENCIES, *latest]):
        batch = latest[name]
        if not batch:
            continue
        stats = aggregate(batch)
        status = "down" if stats["errors"] == len(batch) else "healthy"
        if status != "down" and any(r["level"] != "info" or r["latency"] >= 750 or
                                     max(r["cpu"] or 0, r["memory"] or 0) >= 90 for r in batch):
            status = "degraded"
        services.append(dict(name=name, status=status, depends_on=DEPENDENCIES.get(name, []),
                             cpu=batch[0]["cpu"], memory=batch[0]["memory"], **stats))
    return dict(services=services, series=[dict(time=t, **aggregate(series[t])) for t in reversed(series)])


@router.get("/metrics")
def metrics(u=viewer, source: str = ""):
    with db() as c:
        return _metrics(c, u["org"], source)


@router.get("/overview")
def overview(u=viewer, source: str = ""):
    with db() as c:
        org = u["org"]
        rows = c.execute("""SELECT * FROM incidents WHERE org=? AND (?='' OR source=?) ORDER BY
                            status='resolved', id DESC LIMIT 200""", (org,source,source)).fetchall()
        stats = c.execute("""SELECT avg((julianday(created_at)-julianday(first_seen))*86400),
            avg((julianday(resolved_at)-julianday(created_at))*86400) FROM incidents WHERE org=? AND (?='' OR source=?)""",
            (org,source,source)).fetchone()
        return dict(**_metrics(c, org, source), incidents=[_public(r, u) for r in rows],
                    mttd=round(stats[0] or 0, 3), mttr=round(stats[1] or 0, 3))


def _find(c, u, ident, *, active=False):
    row = c.execute("SELECT * FROM incidents WHERE org=? AND id=?", (u["org"], ident)).fetchone()
    if not row:
        raise HTTPException(404, "Incident not found")
    if active and row["status"] == "resolved":
        raise HTTPException(409, "Incident already resolved")
    return row


def _detail(c, u, ident):
    row = _find(c, u, ident)
    result = _public(row, u)
    result["timeline"] = [dict(r) for r in c.execute("""SELECT time,message FROM timeline
                            WHERE incident=? ORDER BY id DESC LIMIT 300""", (ident,))]
    result["timeline"].reverse()
    result["similar"] = [dict(r) for r in c.execute("""SELECT id,title,status,cause,recommendation
        FROM incidents WHERE org=? AND id!=? AND service=? AND source=?
        ORDER BY (cluster=?) DESC,(status='resolved') DESC,id DESC LIMIT 3""",
        (u["org"], ident, row["service"], row["source"], row["cluster"]))]
    if u["role"] != "viewer":
        result["candidates"] = rank(row["service"], result["evidence"])
    return result


@router.get("/incidents/{ident}")
def incident(ident: int, u=viewer):
    with db() as c:
        return _detail(c, u, ident)


@router.get("/incidents/{ident}/postmortem")
def postmortem(ident: int, u=viewer):
    result = incident(ident, u)
    if not result["resolved_at"]:
        raise HTTPException(409, "Resolve this incident first")
    elapsed = datetime.fromisoformat(result["resolved_at"]) - datetime.fromisoformat(result["created_at"])
    return dict(**result, duration_seconds=elapsed.total_seconds(),
                follow_up=f"Review recurrence of {result['title']} and validate the proposed runbook.")


class Changes(Model):
    status: Literal["open", "acknowledged", "investigating", "resolved"] | None = None
    severity: Literal["P0", "P1", "P2", "P3", "P4"] | None = None
    assignee: str | None = Field(None, max_length=120)


def _resolve(c, row):
    c.execute("""UPDATE incidents SET status='resolved',resolved_at=?,
        action=CASE WHEN action='pending' THEN 'none' ELSE action END WHERE id=?""",
        (stamp(), row["id"]))
    notify(c, row["org"], f"Resolved #{row['id']} · {row['title']}", row["summary"])


def _change(c, u, ident, message):
    _note(c, ident, f"{u['name']} · {message}")
    audit(c, u, "incident", f"#{ident} {message}")
    return _detail(c, u, ident)


@router.patch("/incidents/{ident}")
def update(ident: int, changes: Changes, u=engineer):
    with db() as c:
        _lock(c)
        row = _find(c, u, ident, active=True)
        entries = []
        if "assignee" in changes.model_fields_set:
            name = changes.assignee or None
            if name and not c.execute("""SELECT 1 FROM users JOIN members ON users.id=members.user_id
                                         WHERE org=? AND users.name=?""", (u["org"], name)).fetchone():
                raise HTTPException(422, "Choose a workspace member")
            c.execute("UPDATE incidents SET assignee=? WHERE id=?", (name, ident))
            entries.append(f"Assigned to {name}" if name else "Unassigned")
        if changes.severity:
            c.execute("UPDATE incidents SET severity=? WHERE id=?", (changes.severity, ident))
            entries.append(f"Severity {changes.severity}")
        if changes.status:
            if changes.status == "resolved":
                _resolve(c, row)
            else:
                c.execute("UPDATE incidents SET status=? WHERE id=?", (changes.status, ident))
            entries.append(f"Status {changes.status}")
        if not entries:
            raise HTTPException(422, "No changes provided")
        return _change(c, u, ident, " · ".join(entries))


class Comment(Model):
    message: str = Field(min_length=1, max_length=1500)


@router.post("/incidents/{ident}/comments")
def comment(ident: int, data: Comment, u=analyst):
    quota(f"comment:{u['id']}", 60)
    with db() as c:
        _lock(c)
        _find(c, u, ident)
        _note(c, ident, f"{u['name']} · {redact(data.message)}")
        audit(c, u, "comment", f"#{ident}")
        return _detail(c, u, ident)


@router.post("/incidents/{ident}/investigate")
def investigate(ident: int, u=analyst):
    quota(f"investigate:{u['org']}", 5)
    with db() as c:
        _find(c, u, ident, active=True)
        detail = _detail(c, u, ident)
        ai = c.execute("SELECT ai FROM orgs WHERE id=?", (u["org"],)).fetchone()[0]
    context = [f"Related #{item['id']} ({item['status']}): {item['cause']}"
               for item in detail["similar"]]
    review = local_choice(detail["candidates"], detail["evidence"], context) if ai else None
    result = detail["candidates"][0]
    notes = f"Matched evidence {result['citations']}. " + result["cause"]
    if detail["similar"]:
        notes += " Related incidents " + ", ".join(f"#{i['id']}" for i in detail["similar"])
    if review:
        notes += f" · Local model selected hypothesis {review} (advisory only)."
    with db() as c:
        _lock(c)
        _find(c, u, ident, active=True)
        audit(c,u,"investigate",f"#{ident}")
        c.execute("UPDATE incidents SET status='investigating' WHERE id=?", (ident,))
        return _change(c, u, ident, notes)


def _target(c, row):
    state = c.execute("SELECT * FROM simulation WHERE org=?", (row["org"],)).fetchone()
    if row["source"] != "simulation" or not state or state["revision"] != row["revision"] or \
            state["fault"] != row["runbook"] or row["runbook"] not in FAULTS:
        raise HTTPException(409, "No matching active simulation. External telemetry is read-only.")
    return state


@router.post("/incidents/{ident}/remediate")
def remediate(ident: int, u=engineer):
    with db() as c:
        _lock(c)
        row = _find(c, u, ident, active=True)
        _target(c, row)
        if row["action"] == "pending":
            raise HTTPException(409, "Already awaiting approval")
        c.execute("UPDATE incidents SET action='pending' WHERE id=?", (ident,))
        return _change(c, u, ident, "Requested simulation runbook · " + row["recommendation"])


@router.post("/incidents/{ident}/reject")
def reject(ident: int, u=Depends(require("admin"))):
    with db() as c:
        _lock(c)
        row = _find(c, u, ident, active=True)
        if row["action"] != "pending":
            raise HTTPException(409, "No pending request")
        c.execute("UPDATE incidents SET action='rejected' WHERE id=?", (ident,))
        return _change(c, u, ident, "Rejected simulation runbook")


@router.post("/incidents/{ident}/approve")
def approve(ident: int, u=Depends(require("admin"))):
    with db() as c:
        _lock(c)
        row = _find(c, u, ident, active=True)
        if row["action"] != "pending":
            raise HTTPException(409, "No pending request")
        state = _target(c, row)
        # Only sandbox state changes. Roll back before recording failed verification.
        c.execute("SAVEPOINT runbook")
        c.execute("""UPDATE simulation SET fault='healthy',revision=revision+1,
                     fail_verification=0 WHERE org=?""", (u["org"],))
        current = c.execute("SELECT fault FROM simulation WHERE org=?", (u["org"],)).fetchone()[0]
        probes = _traffic(state["fault"] if state["fail_verification"] else current, 3)
        if len(probes) != 3 * len(DEPENDENCIES) or any(
                p["level"] != "info" or p["latency"] >= 750 for p in probes):
            c.execute("ROLLBACK TO runbook")
            c.execute("RELEASE runbook")
            c.execute("UPDATE incidents SET action='rolled_back' WHERE id=?", (ident,))
            return _change(c, u, ident, "Approved. Checkout probes failed. Restored previous simulation.")
        c.execute("RELEASE runbook")
        _store(c, u["org"], "simulation", stamp(), probes)
        c.execute("UPDATE incidents SET action='verified' WHERE id=?", (ident,))
        _resolve(c, row)
        return _change(c, u, ident, "Approved. Three checkout probes passed. Resolved.")
