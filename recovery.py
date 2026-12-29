"""One monitor per supervised process. No command strings or target URLs cross this API."""
import secrets
import time
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core import audit, db, digest, quota, require, stamp
from ops import _lock, _record, _note, _resolve, _store

router = APIRouter(prefix="/api/monitors")
owner = Depends(require("owner"))
COOLDOWN = 600


def init(c):
    c.execute("""CREATE TABLE IF NOT EXISTS monitors(
        id INTEGER PRIMARY KEY AUTOINCREMENT, org INTEGER REFERENCES orgs(id),
        service TEXT, hash TEXT UNIQUE, mode TEXT DEFAULT 'manual',
        state TEXT DEFAULT 'waiting', incident INTEGER, seen REAL DEFAULT 0,
        approved REAL DEFAULT 0, attempted REAL DEFAULT 0, auto INTEGER DEFAULT 0,
        UNIQUE(org,service))""")


class Registration(BaseModel):
    service: str = Field(pattern=r'^[A-Za-z][A-Za-z0-9_.-]{0,47}$')


class Control(BaseModel):
    mode: Literal['paused','manual','auto','approve']
    incident: int | None = None


class Heartbeat(Registration):
    model_config = ConfigDict(extra='forbid')
    state: Literal['down','healthy','failed']
    auto: bool = False


@router.post("")
def create(body: Registration, u=owner):
    token = "sam_"+secrets.token_hex(32)
    with db() as c:
        _lock(c)
        if c.execute("SELECT count(*) FROM monitors WHERE org=?", (u['org'],)).fetchone()[0] >= 10:
            raise HTTPException(409, "Maximum ten monitors")
        rec = c.execute("INSERT OR IGNORE INTO monitors(org,service,hash) VALUES(?,?,?)",
                        (u['org'],body.service,digest(token)))
        if not rec.rowcount:
            raise HTTPException(409, "Service already registered")
        audit(c,u,"monitor.created",body.service)
        return {"id":rec.lastrowid,"token":token}


@router.get("")
def listing(u=Depends(require('engineer'))):
    with db() as c:
        return [dict(r) for r in c.execute("""SELECT id,service,mode,state,incident,seen,auto,approved,attempted
                          FROM monitors WHERE org=? ORDER BY id""",(u['org'],))]


@router.delete("/{mid}")
def remove(mid:int,u=owner):
    with db() as c:
        r=c.execute("DELETE FROM monitors WHERE org=? AND id=? RETURNING service",(u['org'],mid)).fetchone()
        if not r:
            raise HTTPException(404,"Unknown monitor")
        audit(c,u,"monitor.revoked",r['service'])
    return {"ok":True}


def active(c,r):
    return c.execute("""SELECT * FROM incidents WHERE org=? AND id=? AND source='monitor'
                   AND service=? AND status!='resolved'""",(r['org'],r['incident'],r['service'])).fetchone()


@router.patch("/{mid}")
def control(mid:int,body:Control,u=owner):
    with db() as c:
        _lock(c)
        r=c.execute("SELECT * FROM monitors WHERE org=? AND id=?",(u['org'],mid)).fetchone()
        if not r:
            raise HTTPException(404,"Unknown monitor")
        if body.mode=='approve':
            now=time.time()
            if (r['mode']!='manual' or r['state']!='down' or now-r['seen']>60
                    or now-r['attempted']<COOLDOWN or r['incident']!=body.incident or not active(c,r)):
                raise HTTPException(409,"No recent outage eligible for restart")
            c.execute("UPDATE monitors SET approved=? WHERE id=?",(now+60,mid))
            _note(c,r['incident'],"Owner approved one restart for 60 seconds")
        else:
            c.execute("UPDATE monitors SET mode=?,approved=0 WHERE id=?",(body.mode,mid))
        audit(c,u,"monitor."+body.mode,r['service'])
    return {"ok":True}


@router.post("/heartbeat")
def heartbeat(body:Heartbeat,request:Request):
    auth=request.headers.get('authorization','')
    if not auth.startswith('Bearer sam_'):
        raise HTTPException(401,'Monitor key required')
    with db() as c:
        _lock(c)
        r=c.execute("SELECT * FROM monitors WHERE hash=? AND service=?",
                    (digest(auth[7:]),body.service)).fetchone()
        if not r:
            raise HTTPException(401,'Invalid monitor key or service')
        quota('monitor:'+str(r['id']),30)
        now=time.time()
        org=r['org']
        u={'org':org,'email':'monitor:'+r['service']}
        row=active(c,r)
        state=body.state
        attempted,approved=r['attempted'],r['approved']
        restart=False
        event=dict(service=r['service'],trace_id=uuid.uuid4().hex,latency=0,
                   message='Three failed local health checks',level='error')
        if state=='healthy':
            _store(c,org,'monitor',stamp(),[dict(event,message='Three successful local health checks',level='info')])
            if row:
                result='verified' if row['action']=='restarting' else 'recovered'
                c.execute("UPDATE incidents SET action=? WHERE id=?",(result,row['id']))
                _note(c,row['id'],"Three successful health checks · "+result)
                audit(c,u,'monitor.'+result,body.service)
                _resolve(c,row)
            approved=0
            ident=None
        else:
            if not row:
                approved=0
                ident=_record(c,org,[event],'monitor')['incidents'][0]
                c.execute("""UPDATE incidents SET title=?,cause=?,recommendation=? WHERE id=?""",
                    (body.service+" · Health check failed","The supervised process stopped responding.",
                     "Inspect the service logs and review restart policy in Recovery.",ident))
            else:
                ident=row['id']
                c.execute("UPDATE incidents SET last_seen=? WHERE id=?",(stamp(),ident))
            if state=='failed' or r['state']=='failed' or (r['state']=='restarting' and now-attempted>180):
                if r['state']!='failed':
                    _note(c,ident,"Recovery failed or timed out. Automatic retries locked until healthy.")
                    audit(c,u,'monitor.failed',body.service)
                state='failed'
                approved=0
                c.execute("UPDATE incidents SET action='failed' WHERE id=?",(ident,))
            elif r['state']=='restarting':
                state='restarting'
            elif now-attempted>=COOLDOWN and ((r['mode']=='manual' and approved>now) or
                                             (r['mode']=='auto' and body.auto)):
                restart=True
                attempted,approved,state=now,0,'restarting'
                c.execute("UPDATE incidents SET action='restarting' WHERE id=?",(ident,))
                _note(c,ident,"One supervised restart authorized · "+r['mode'])
                audit(c,u,"monitor.restart",body.service)
        c.execute("""UPDATE monitors SET state=?,incident=?,seen=?,approved=?,attempted=?,auto=? WHERE id=?""",
                  (state,ident,now,approved,attempted,body.auto,r['id']))
        return {"restart":restart,"mode":r['mode'],"state":state,"incident":ident}
