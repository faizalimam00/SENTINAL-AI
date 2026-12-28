from unittest import TestCase
from unittest.mock import patch
import os
import tempfile

from fastapi.testclient import TestClient
from main import app
from core import buckets, db


class Accounts(TestCase):
    def setUp(self):
        buckets.clear()
        tmp=self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ,SENTINEL_DB=tmp+'/test.db',SENTINEL_NO_WORKERS='1'))
        self.client=self.enterContext(TestClient(app,headers={'X-Sentinel':'1'}))
        self.creds={'name':'Test','email':'one@example.org','password':'a test password','org_name':'Demo'}
        self.assertEqual(self.client.post('/api/register',json=self.creds).status_code,200)

    def test_isolation_rotation(self):
        t=self.client
        key=t.post('/api/keys',json={'name':'SDK'}).json()['token']
        kid=t.get('/api/settings').json()['keys'][0]['id']
        t.post(f'/api/keys/{kid}/rotate',json={'name':'SDK'}).raise_for_status()
        self.assertEqual(t.post('/api/ingest',headers={'Authorization':'Bearer '+key},
                                json={'events':[{'service':'orders','message':'ok'}]}).status_code,401)
        with db() as c:
            self.assertNotIn(key,str(c.execute("select hash from tokens").fetchone()[0]))
        t.post('/api/register',json=dict(self.creds,email='two@example.org')).raise_for_status()
        self.assertEqual(t.get('/api/settings').json()['keys'],[])
        self.assertEqual(t.delete(f'/api/keys/{kid+1}').status_code,404)
        self.assertEqual(len(t.get('/api/members').json()),1)

    def test_invited_permissions_and_logout(self):
        t=self.client
        email='new@example.org'
        code=t.post('/api/invites',json=dict(role="viewer",email=email)).json()['token']
        t.post('/api/register',json=dict(self.creds,email=email,invite=code)).raise_for_status()
        self.assertEqual(t.get('/api/me').json()['role'],'viewer')
        for path in ('settings','export','logs','integrations'):
            self.assertEqual(t.get('/api/'+path).status_code,403)
        self.assertEqual(t.post('/api/simulate',json={'fault':'pool'}).status_code,403)
        t.post('/api/logout',json={}).raise_for_status()
        self.assertEqual(t.get('/api/me').status_code,401)
        self.assertEqual(t.post('/api/login',json=self.creds).json()['role'],'owner')
        self.assertEqual(t.post('/api/keys',json={'name':'X'},headers={'X-Sentinel':'0'}).status_code,403)

    def test_backup_restore(self):
        from maintenance import copy_database
        import sqlite3
        from contextlib import closing
        source=os.environ['SENTINEL_DB']
        copy_database(source,source+'.backup')
        with self.assertRaises(FileExistsError):
            copy_database(source,source+'.backup')
        copy_database(source+'.backup',source+'.restored',True)
        with closing(sqlite3.connect(source+'.restored')) as c:
            self.assertEqual(c.execute('select count(*) from sessions').fetchone()[0],0)
            self.assertEqual(c.execute('select count(*) from users').fetchone()[0],1)
