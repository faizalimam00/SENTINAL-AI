"""Run with python -m uvicorn main:app --port 8000 (one process)."""
import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

import core
import accounts
import integrations
import ops
import recovery


def housekeeping():
    with core.db() as c:
        for t in ("sessions","invites"):
            c.execute(f"delete from {t} where expires<=?",(time.time(),))
        for org,days in c.execute("select id,retention from orgs").fetchall():
            cutoff = (datetime.now(timezone.utc)-timedelta(days=days)).isoformat()
            ops.purge(c,org,cutoff)
            integrations.purge(c,org,cutoff)
            c.execute("delete from audits where org=? and time<?",(org,cutoff))


async def worker(task,delay):
    while True:
        await asyncio.sleep(delay)
        try:
            await asyncio.to_thread(task)
        except Exception:
            logging.exception("Worker %s failed",task.__module__)


@asynccontextmanager
async def lifespan(app):
    with core.db() as c:
        for module in (core,ops,integrations,recovery):
            module.init(c)
    housekeeping()
    tasks = [] if os.getenv("SENTINEL_NO_WORKERS")=="1" else [
        asyncio.create_task(worker(task,delay)) for task,delay in
        [(ops.tick,10),(integrations.tick,10),(housekeeping,3600)]]
    try:
        yield
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


app = FastAPI(title="SentinelAI",version="0.1.0",lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware,allowed_hosts=os.getenv(
    "SENTINEL_HOSTS","localhost,127.0.0.1,testserver").split(","))


@app.middleware("http")
async def guard(req:Request,call_next):
    if req.method not in ("GET","HEAD","OPTIONS"):
        if req.url.path!="/api/ingest" and req.headers.get("x-sentinel")!="1":
            return JSONResponse({"detail":"X-Sentinel required"},403)
        size = req.headers.get("content-length","0" if req.method=="DELETE" and "transfer-encoding" not in req.headers else "")
        if not size.isdigit() or len(size)>8 or int(size)>1048576:
            return JSONResponse({"detail":"Content-Length required, maximum 1 MiB"},413)
    res = await call_next(req)
    res.headers["Cache-Control"]="no-store"
    res.headers["X-Content-Type-Options"]="nosniff"
    res.headers["Referrer-Policy"]="no-referrer"
    if req.url.path not in ('/docs','/redoc','/docs/oauth2-redirect'):
        res.headers["Content-Security-Policy"]="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    return res


@app.exception_handler(RequestValidationError)
async def invalid(request,exc):
    err=exc.errors()[0]
    return JSONResponse({"detail":".".join(map(str,err['loc']))+" "+err['msg']},422)


@app.get("/api/health")
def health():
    with core.db() as c:
        c.execute("select 1 from orgs limit 1")
    return {"status":"ok","runtime":"local"}


for module in (accounts,ops,integrations,recovery):
    app.include_router(module.router)
app.mount("/",StaticFiles(directory=Path(__file__).parent/"web",html=True))
