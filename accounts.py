import os
import re
import secrets
import sqlite3
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from core import audit, db, digest, password, quota, require, stamp
import ops

router = APIRouter(prefix='/api')
admin = Depends(require('admin'))
anyone = Depends(require())


class Credentials(BaseModel):
    email: str = Field(min_length=3,max_length=200)
    password: str = Field(min_length=10,max_length=128)


class Register(Credentials):
    name: str = Field(min_length=1,max_length=70)
    org_name: str = Field(default="Workspace",max_length=80)
    invite: str | None = None


def normalize(email):
    email = email.strip().lower()
    if not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',email):
        raise HTTPException(422,"Enter a valid email")
    return email


def session(c, uid, response):
    token = secrets.token_urlsafe(32)
    c.execute("insert into sessions values(?,?,?)",(digest(token),uid,time.time()+43200))
    response.set_cookie('sid',token,httponly=True,samesite='strict',max_age=43200,
                        secure=os.getenv("SENTINEL_HTTPS")=="1")
    u = dict(c.execute("""select users.id,users.name,email,org,role,orgs.name org_name,plan
       from users join members on members.user_id=users.id join orgs on orgs.id=org where users.id=?""",(uid,)).fetchone())
    audit(c,u,"session.start")
    return u


@router.post("/register")
def register(b:Register, request:Request, response:Response):
    email = normalize(b.email)
    quota("signup:"+request.client.host,5,900)
    if not b.name.strip() or not (b.org_name.strip() or b.invite):
        raise HTTPException(422,"Enter a name and workspace")
    if not b.invite and os.getenv("SENTINEL_INVITE_ONLY")=="1":
        raise HTTPException(403,"An invitation is required")
    encoded = password(b.password)
    with db() as c:
        try:
            uid = c.execute("insert into users(email,name,password) values(?,?,?)",
                            (email,b.name.strip(),encoded)).lastrowid
        except sqlite3.IntegrityError:
            raise HTTPException(409,"Account unavailable")
        if b.invite:
            row = c.execute("delete from invites where hash=? and email=? and expires>? returning org,role",
                            (digest(b.invite.strip()),email,time.time())).fetchone()
            if not row:
                raise HTTPException(400,"Invalid or expired invitation")
            org, role = row
        else:
            org = c.execute("insert into orgs(name) values(?)",(b.org_name.strip(),)).lastrowid
            role = "owner"
            ops.seed(c,org)
        c.execute("insert into members values(?,?,?)",(uid,org,role))
        return session(c,uid,response)


@router.post("/login")
def login(b:Credentials, request:Request, response:Response):
    email = normalize(b.email)
    bucket = f"login:{request.client.host}:{email}"
    quota(bucket,5,900)
    quota("attempts:"+request.client.host,30,900)
    with db() as c:
        row = c.execute("select id,password from users where email=?",(email,)).fetchone()
        encoded = row["password"] if row else "00"*16+"."
        if not secrets.compare_digest(password(b.password,encoded.split('.')[0]),encoded):
            raise HTTPException(401,"Invalid email or password")
        return session(c,row["id"],response)


@router.post("/logout")
def logout(request:Request,response:Response):
    with db() as c:
        c.execute("delete from sessions where hash=?",(digest(request.cookies.get('sid','')),))
    response.delete_cookie("sid")
    return {"ok":True}


@router.get("/me")
def me(u=anyone):
    return u


@router.get("/members")
def members(u=anyone):
    with db() as c:
        return c.execute("select id,name,email,role from members join users on users.id=user_id where org=?",(u['org'],)).fetchall()


class Role(BaseModel):
    role: Literal["admin","engineer","analyst","viewer"]


class Invite(Role):
    email:str = Field(max_length=200)


@router.post("/invites")
def invite(b:Invite,u=admin):
    email = normalize(b.email)
    value = secrets.token_urlsafe(32)
    with db() as c:
        if c.execute("select id from users where email=?",(email,)).fetchone():
            raise HTTPException(409,"Use an email without an existing account")
        c.execute("delete from invites where org=? and email=?",(u['org'],email))
        c.execute("insert into invites values(?,?,?,?,?)",(digest(value),u['org'],email,b.role,time.time()+86400))
        audit(c,u,"invite",email+" / "+b.role)
    return {"token":value}


@router.patch("/members/{uid}")
def change(uid:int,b:Role,u=admin):
    with db() as c:
        if uid==u['id'] or not c.execute("update members set role=? where org=? and user_id=? and role!='owner'",
                                        (b.role,u['org'],uid)).rowcount:
            raise HTTPException(403,"Cannot change this member")
        audit(c,u,"role",f"{uid} / {b.role}")
    return {"ok":True}


class Key(BaseModel):
    name:str = Field(min_length=1,max_length=64)


@router.post("/keys")
@router.post("/keys/{kid}/rotate")
def issue(b:Key,kid:int|None=None,u=admin):
    token = "sai_"+secrets.token_urlsafe(32)
    with db() as c:
        if kid is not None:
            revoke(c,u,kid)
        if c.execute("select count(*) from tokens where org=?",(u["org"],)).fetchone()[0]>=20:
            raise HTTPException(409,"Limit of 20 keys")
        c.execute("insert into tokens(org,name,hash,created) values(?,?,?,?)",(u['org'],b.name,digest(token),stamp()))
        audit(c,u,"key.create",b.name)
    return {"token":token}


def revoke(c,u,kid):
    if not c.execute("delete from tokens where id=? and org=?",(kid,u['org'])).rowcount:
        raise HTTPException(404,"Key missing")
    audit(c,u,"key.revoke",str(kid))


@router.delete("/keys/{kid}")
def remove(kid:int,u=admin):
    with db() as c:
        revoke(c,u,kid)
    return {"ok":True}


class Settings(BaseModel):
    plan:Literal["free","team"]
    threshold:int = Field(ge=1,le=100)
    retention:int = Field(ge=1,le=90)
    ai:bool


@router.patch("/settings")
def configure(b:Settings,u=admin):
    if b.plan!=u['plan'] and u['role']!='owner':
        raise HTTPException(403,"Only owners can change plan")
    if b.plan=='free' and b.retention>7:
        raise HTTPException(422,"Free retention is 1–7 days")
    with db() as c:
        c.execute("update orgs set plan=?,threshold=?,retention=?,ai=? where id=?",
                  (b.plan,b.threshold,b.retention,b.ai,u['org']))
        audit(c,u,"settings",b.model_dump_json())
    return {"ok":True}


@router.get("/settings")
def settings(u=admin):
    with db() as c:
        arg = (u['org'],)
        return {**dict(c.execute("select * from orgs where id=?",arg).fetchone()),
                "keys":c.execute("select id,name,created from tokens where org=?",arg).fetchall(),
                "audit":c.execute("select actor,event,detail,time from audits where org=? order by id desc limit 80",arg).fetchall(),
                "events":c.execute("select count(*) from events where org=?",arg).fetchone()[0],
                "usage":c.execute("select count(*) from audits where org=? and event like '%investigat%'",arg).fetchone()[0]}


@router.get("/export")
def export_data(u=admin):
    quota("export:"+str(u["org"]),5)
    with db() as c:
        audit(c,u,"export")
        return {t:[dict(r) for r in c.execute(f"select * from {t} where org=? order by id desc limit 5000",(u['org'],))]
                for t in ("incidents","events","audits")}
