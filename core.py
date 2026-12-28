"""Single-process deployment. All resource queries must include the current org."""
import hashlib
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone

from fastapi import HTTPException, Request

roles = ('viewer', 'analyst', 'engineer', 'admin', 'owner')
buckets = {}
lock = threading.Lock()
password_slots = threading.BoundedSemaphore(2)


def stamp():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def db():
    c = sqlite3.connect(os.getenv("SENTINEL_DB", "sentinel.db"), timeout=8)
    c.row_factory = sqlite3.Row
    try:
        c.execute("pragma foreign_keys=on")
        with c:
            yield c
    finally:
        c.close()


def init(c):
    c.executescript("""
    pragma journal_mode=WAL;
    create table if not exists orgs(id integer primary key, name text not null,
      plan text default 'free', retention integer default 7, threshold integer default 10, ai integer default 1);
    create table if not exists users(id integer primary key, email text unique, name text, password text);
    create table if not exists members(user_id integer primary key references users, org integer references orgs, role text);
    create table if not exists sessions(hash text primary key, user_id integer references users, expires real);
    create table if not exists invites(hash text primary key, org integer, email text, role text, expires real);
    create table if not exists tokens(id integer primary key autoincrement, org integer, name text, hash text unique, created text);
    create table if not exists audits(id integer primary key, org integer, actor text, event text, detail text, time text);
    create index if not exists audit_org on audits(org,id);
    pragma user_version=1;
    """)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password(value, salt=None):
    salt = salt or secrets.token_hex(16)
    with password_slots:
        return salt + "." + hashlib.scrypt(value.encode(),salt=bytes.fromhex(salt),
        n=2**17, r=8, p=1, maxmem=180*1024**2).hex()


def quota(bucket, limit, seconds=60, cost=1):
    now = time.monotonic()
    with lock:
        if len(buckets) > 10000:
            for k in list(buckets):
                if buckets[k][0] <= now:
                    del buckets[k]
            if len(buckets) > 10000 and bucket not in buckets:
                raise HTTPException(429, "Busy, retry later")
        end, used = buckets.get(bucket, (0,0))
        if end <= now:
            end, used = now+seconds, 0
        if used+cost > limit:
            raise HTTPException(429, "Rate limit reached", headers={"Retry-After":str(int(end-now)+1)})
        buckets[bucket] = end, used+cost


def audit(c, u, event, detail=''):
    c.execute("insert into audits(org,actor,event,detail,time) values(?,?,?,?,?)",
              (u['org'],u.get('email','ingest'),event,str(detail)[:500],stamp()))


def require(role="viewer"):
    def check(request: Request):
        with db() as c:
            u = c.execute("""select users.id, users.name,email,org,role,orgs.name org_name,plan
             from sessions join users on users.id=sessions.user_id join members on members.user_id=users.id
             join orgs on orgs.id=org where sessions.hash=? and expires>?""",
             (digest(request.cookies.get("sid","")), time.time())).fetchone()
        if not u:
            raise HTTPException(401,"Sign in required")
        if roles.index(u["role"]) < roles.index(role):
            raise HTTPException(403,"Insufficient permissions")
        read = request.method == "GET"
        quota(f"user-{u['id']}-{read}",120 if read else 60)
        return dict(u)
    return check


def key_user(request: Request):
    auth = request.headers.get('authorization','')
    if auth.startswith("Bearer "):
        with db() as c:
            row = c.execute("""select tokens.id,org,plan,threshold,ai from tokens
                join orgs on orgs.id=org where hash=?""",(digest(auth[7:]),)).fetchone()
            if row:
                return {**dict(row),"name":"SDK","email":f"key:{row['id']}","role":"ingest"}
    raise HTTPException(401,"Valid ingestion token required")
