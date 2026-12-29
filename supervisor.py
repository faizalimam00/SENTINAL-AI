"""Foreground process supervisor for one operator-supplied service. No remote commands."""
import argparse
from getpass import getpass
import os
import re
import socket
import subprocess
import time
from urllib.parse import urlsplit

import httpx


class Supervisor:
    def __init__(self, origin, key, service, health, command, allow_auto=False):
        target=urlsplit(health)
        if (target.scheme!='http' or target.hostname!='127.0.0.1' or not target.port or
                target.username is not None or target.query or target.fragment):
            raise ValueError('Use http://127.0.0.1:PORT/health without credentials or query')
        server=urlsplit(origin)
        if (not server.hostname or server.username is not None or server.path not in ('','/') or
            server.query or server.fragment or not (server.scheme=='https' or
            (server.scheme=='http' and server.hostname in ('localhost','127.0.0.1')))):
            raise ValueError('Use an HTTPS origin or loopback HTTP')
        if not key.startswith('sam_') or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.-]{0,47}',service):
            raise ValueError('Invalid monitor key or service')
        if not command:
            raise ValueError('Provide a foreground command after --')
        self.service=service
        self.port=target.port
        self.url=origin.rstrip('/')+'/api/monitors/heartbeat'
        self.auth={'Authorization':'Bearer '+key,'X-Sentinel':'1'}
        self.health=health
        self.command=tuple(command)
        self.auto=allow_auto
        self.process=None
        self.last_attempt=float('-inf')
        self.locked=False
        self.pending=None
        self.client=httpx.Client(timeout=4,follow_redirects=False,trust_env=False)

    def start(self):
        # A pre-existing listener belongs to somebody else. Never adopt it.
        with socket.socket() as sock:
            sock.settimeout(1)
            if sock.connect_ex(('127.0.0.1',self.port))==0:
                raise RuntimeError('Health port already in use')
        env={k:v for k,v in os.environ.items() if not k.startswith('SENTINEL_')}
        self.process=subprocess.Popen(self.command,env=env,stdin=subprocess.DEVNULL,shell=False)

    def stop(self):
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            # Do not force-kill a process that failed to drain.
            self.process.wait(timeout=8)

    def healthy(self):
        if not self.process or self.process.poll() is not None:
            return False
        try:
            with self.client.stream('GET',self.health,timeout=2) as response:
                return response.is_success and self.process.poll() is None
        except httpx.HTTPError:
            return False

    def report(self,state):
        r=self.client.post(self.url,headers=self.auth,json={
            'service':self.service,'state':state,'auto':self.auto})
        r.raise_for_status()
        return r.json()

    def verify(self,timeout=45,interval=2):
        deadline=time.monotonic()+timeout
        successes=0
        while time.monotonic()<deadline:
            if self.process.poll() is not None:
                return False
            successes=successes+1 if self.healthy() else 0
            if successes>=3:
                return True
            time.sleep(interval)
        return False

    def recover(self,permit,timeout=45,interval=2):
        # No network-supplied process identifiers, arguments, file paths or addresses.
        if (permit.get('restart') is not True or permit.get('state')!='restarting' or
                permit.get('mode') not in (('auto','manual') if self.auto else ('manual',)) or
                self.locked or time.monotonic()-self.last_attempt<600 or self.healthy()):
            return False
        self.locked=True
        self.last_attempt=time.monotonic()
        try:
            self.stop()
            self.start()
            success=self.verify(timeout,interval)
        except (OSError,subprocess.TimeoutExpired,RuntimeError):
            success=False
        self.pending='healthy' if success else 'failed'
        self.locked=not success
        return success

    def run(self,interval=5,grace=15):
        self.start()
        time.sleep(grace)
        passed=failed=0
        last_report=float('-inf')
        while True:
            ok=self.healthy()
            passed,failed=(passed+1,0) if ok else (0,failed+1)
            if passed>=3:
                self.locked=False
            # Never retry a stale success if the replacement has since died.
            if self.pending=='healthy' and not ok:
                self.pending=None
            state=self.pending or ('healthy' if passed>=3 else 'down' if failed>=3 else None)
            if state and (self.pending or time.monotonic()-last_report>=15):
                try:
                    permit=self.report(state)
                    self.pending=None
                    last_report=time.monotonic()
                    print(self.service,state,permit['mode'],permit['state'],flush=True)
                    if state=='down' and failed>=3 and permit.get('restart') is True:
                        self.recover(permit)
                        passed=failed=0
                        if self.pending:
                            continue
                except (httpx.HTTPError,ValueError,KeyError):
                    last_report=time.monotonic()
                    print('Control plane unavailable or key revoked. No new restart authorized.',flush=True)
                    time.sleep(10)
            time.sleep(interval)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin',default='http://127.0.0.1:8000')
    parser.add_argument('--service',required=True)
    parser.add_argument('--health',required=True)
    parser.add_argument('--allow-auto',action='store_true')
    parser.add_argument('command',nargs=argparse.REMAINDER)
    args=parser.parse_args()
    if args.command[:1]!=['--']:
        parser.error('Separate the local service command with --')
    key=os.environ.pop('SENTINEL_MONITOR_KEY','') or getpass('Monitor key (hidden): ').strip()
    supervisor=Supervisor(args.origin,key,args.service,args.health,args.command[1:],args.allow_auto)
    try:
        supervisor.run()
    except KeyboardInterrupt:
        print('Stopping supervised service.')
    finally:
        supervisor.stop()
        supervisor.client.close()


if __name__=='__main__':
    main()
