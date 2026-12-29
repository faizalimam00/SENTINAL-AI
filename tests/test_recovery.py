from contextlib import closing
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch
import os
import socket
import subprocess
import sys
import tempfile
import time

from fastapi.testclient import TestClient
from main import app
from core import buckets
from supervisor import Supervisor


class Recovery(TestCase):
    def setUp(self):
        buckets.clear()
        self.tmp=self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ,SENTINEL_DB=self.tmp+'/data.db',SENTINEL_NO_WORKERS='1'))
        self.t=self.enterContext(TestClient(app,headers={'X-Sentinel':'1'}))
        self.creds={'name':'Owner','email':'a@example.invalid','password':'temporary-only'}
        self.t.post('/api/register',json=self.creds).raise_for_status()
        rec=self.t.post('/api/monitors',json={'service':'demo'}).json()
        self.path='/api/monitors/'+str(rec['id'])
        self.headers={'Authorization':'Bearer '+rec['token']}
        self.key=rec['token']

    def beat(self,state='down',auto=True):
        return self.t.post('/api/monitors/heartbeat',headers=self.headers,
                           json={'service':'demo','state':state,'auto':auto}).raise_for_status().json()

    def mode(self,mode,incident=None):
        return self.t.patch(self.path,json=dict(mode=mode,incident=incident))

    def test_manual_approval_once_and_cooldown(self):
        event=self.beat()
        self.assertFalse(event['restart'])
        ident=event['incident']
        self.assertEqual(self.mode('approve',ident+1).status_code,409)
        self.mode('approve',ident).raise_for_status()
        self.assertTrue(self.beat()['restart'])
        self.assertFalse(self.beat()['restart'])
        self.beat('healthy')
        row=self.t.get('/api/incidents/'+str(ident)).json()
        self.assertEqual((row['status'],row['action']),('resolved','verified'))
        self.mode('auto').raise_for_status()
        self.assertFalse(self.beat()['restart'])

    def test_policy_and_revocation(self):
        self.mode('paused').raise_for_status()
        self.assertFalse(self.beat()['restart'])
        self.mode('auto').raise_for_status()
        self.assertFalse(self.beat(auto=False)['restart'])
        self.assertTrue(self.beat()['restart'])
        self.assertEqual(self.beat('failed')['state'],'failed')
        self.assertFalse(self.beat()['restart'])
        self.assertNotIn(self.key,self.t.get('/api/monitors').text)
        self.assertEqual(self.t.post('/api/monitors/heartbeat',headers=self.headers,
            json={'service':'other','state':'down'}).status_code,401)
        self.t.delete(self.path).raise_for_status()
        self.assertEqual(self.t.post('/api/monitors/heartbeat',headers=self.headers,
            json={'service':'demo','state':'down'}).status_code,401)

    def test_isolation(self):
        self.t.post('/api/register',json=dict(self.creds,email='second@example.invalid')).raise_for_status()
        self.assertEqual(self.t.get('/api/monitors').json(),[])
        self.assertEqual(self.mode('auto').status_code,404)

    def test_process_exit_restart_new_pid_and_verified(self):
        with closing(socket.socket()) as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        command=[sys.executable,'examples/recovery_service.py','--port',str(port),
                 '--marker',self.tmp+'/once','--lifetime','1.5']
        runner=Supervisor('http://127.0.0.1:8000',self.key,'demo',
                          f'http://127.0.0.1:{port}/health',command,True)
        self.addCleanup(runner.client.close)
        self.addCleanup(runner.stop)
        runner.start()
        self.assertTrue(runner.verify(3,.05))
        pid=runner.process.pid
        runner.process.wait(5)
        self.assertFalse(runner.healthy())
        self.mode('auto').raise_for_status()
        permit=self.beat()
        self.assertTrue(runner.recover(permit,3,.05))
        self.assertNotEqual(pid,runner.process.pid)
        self.assertTrue(runner.healthy())
        self.assertFalse(runner.recover(permit,3,.05))
        self.beat(runner.pending)
        self.assertEqual(self.t.get('/api/incidents/'+str(permit['incident'])).json()['action'],'verified')

    def test_monitor_key_masking_and_permissions(self):
        from redaction import redact
        self.assertEqual(redact(self.key),'[REDACTED]')
        email='admin@example.invalid'
        invite=self.t.post('/api/invites',json={'email':email,'role':'admin'}).json()['token']
        self.t.post('/api/register',json=dict(self.creds,email=email,invite=invite)).raise_for_status()
        self.assertNotIn(self.key,self.t.get('/api/monitors').text)
        self.assertEqual(self.mode('auto').status_code,403)
        self.assertEqual(self.t.delete(self.path).status_code,403)

    def test_local_auto_opt_in_and_failed_launch_lockout(self):
        with closing(socket.socket()) as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        runner=Supervisor('http://127.0.0.1:8000',self.key,'demo',
                          f'http://127.0.0.1:{port}/health',[sys.executable,'-c','raise SystemExit(1)'])
        self.addCleanup(runner.client.close)
        self.addCleanup(runner.stop)
        permission={'mode':'auto','state':'restarting','restart':True}
        self.assertFalse(runner.recover(permission))
        self.assertIsNone(runner.process)
        runner.auto=True
        self.assertFalse(runner.recover(permission,2,.05))
        self.assertEqual(runner.pending,'failed')
        self.assertTrue(runner.locked)
        original=runner.process
        runner.last_attempt=float('-inf')
        self.assertFalse(runner.recover(permission))
        self.assertIs(original,runner.process)
