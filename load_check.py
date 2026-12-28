"""Bounded, offline ASGI smoke load against a disposable database."""
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from time import perf_counter
from unittest.mock import patch
from fastapi.testclient import TestClient
from main import app


def run():
    with tempfile.TemporaryDirectory() as root, patch.dict(os.environ,
            SENTINEL_DB=root+'/load.db',SENTINEL_NO_WORKERS='1',SENTINEL_INTEGRATIONS='{}',
            SENTINEL_INVITE_ONLY='0'), TestClient(app,headers={'X-Sentinel':'1'}) as client:
        client.post('/api/register',json={'name':'Test','email':'load@example.invalid',
                    'password':'local test fixture'}).raise_for_status()
        key=client.post('/api/keys',json={'name':'load'}).json()['token']
        def submit(i):
            events=[dict(service='checkout',message='ok',latency=18,trace_id=f'{i}-{j}') for j in range(50)]
            start=perf_counter()
            r=client.post('/api/ingest',headers={'authorization':'Bearer '+key},json={'events':events})
            r.raise_for_status()
            assert r.json()['accepted']==50
            return perf_counter()-start
        with ThreadPoolExecutor(max_workers=4) as pool:
            start=perf_counter()
            samples=sorted(pool.map(submit,range(20)))
            elapsed=perf_counter()-start
        assert len(client.get('/api/logs?service=checkout&limit=1000').json())==1000
        assert client.post('/api/ingest',headers={'authorization':'Bearer '+key},
             json={'events':[{'service':'checkout','message':'over quota'}]}).status_code==429
        print(f'1000 events, 20 batches, 4 threads. {elapsed:.3f}s total, p95 {samples[18]*1000:.1f}ms. Quota enforced.')


if __name__=='__main__':
    run()
