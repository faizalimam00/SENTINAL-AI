"""Exercise the complete sandbox lifecycle against an isolated SQLite database."""
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from benchmark import evaluate
import core
import ops


class Operations(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {
            "SENTINEL_DB": os.path.join(temp, "test.db"), "SENTINEL_NO_WORKERS": "1",
            "SENTINEL_OLLAMA_MODEL": "", "SENTINEL_HTTPS": "0", "SENTINEL_INVITE_ONLY": "0",
        }))
        core.buckets.clear()
        from main import app
        self.client = self.enterContext(TestClient(app, headers={"X-Sentinel": "1"}))
        self.register("user")

    def register(self, name):
        res = self.client.post("/api/register", json={"email": name + "@example.com",
            "name": name, "password": "long-password", "org_name": "Demo"})
        self.assertEqual(res.status_code, 200, res.text)

    def simulate(self, fault, **kw):
        res = self.client.post("/api/simulate", json=dict(fault=fault, **kw))
        self.assertEqual(res.status_code, 200, res.text)
        ident, = res.json()["incidents"]
        return f"/api/incidents/{ident}"

    def test_faults_and_recovery(self):
        metrics = evaluate(4)
        self.assertEqual(metrics["correct_top_cause"], metrics["faults"])
        self.assertEqual(metrics["false_alarms"], 0)
        before = self.client.get("/api/overview").json()
        self.assertEqual(len(before["services"]), 6)
        self.assertFalse(before["incidents"])
        path = self.simulate("pool")
        self.assertEqual(path, self.simulate("pool"))
        self.assertEqual(self.client.get(path).json()["occurrences"], 2)
        update = self.client.patch(path, json={"status": "acknowledged", "assignee": "user"})
        self.assertEqual(update.json()["assignee"], "user")
        self.client.post(path + "/comments", json={"message": "recheck token=secret-value"})
        result = self.client.post(path + "/investigate")
        self.assertNotIn("secret-value", result.text)
        self.assertEqual(result.json()["candidates"][0]["runbook"], "pool")
        self.assertEqual(self.client.post(path + "/approve").status_code, 409)
        self.assertEqual(self.client.post(path + "/remediate").json()["action"], "pending")
        self.assertEqual(self.client.post(path + "/approve").json()["action"], "verified")
        self.assertEqual(self.client.post(path + "/approve").status_code, 409)
        self.assertEqual(self.client.get(path + "/postmortem").json()["status"], "resolved")
        services = self.client.get("/api/metrics").json()["services"]
        self.assertTrue(all(s["status"] == "healthy" for s in services))

    def test_rollback_role_and_stale_approval(self):
        path = self.simulate("timeout", fail_verification=True)
        self.client.post(path + "/remediate")
        with core.db() as c:
            c.execute("UPDATE members SET role='engineer'")
        self.assertEqual(self.client.post(path + "/approve").status_code, 403)
        with core.db() as c:
            c.execute("UPDATE members SET role='admin'")
        self.assertEqual(self.client.post(path + "/approve").json()["action"], "rolled_back")
        with core.db() as c:
            self.assertEqual(c.execute("SELECT fault FROM simulation").fetchone()[0], "timeout")
            c.execute("UPDATE incidents SET created_at='2000-01-01T00:00:00+00:00'")
        ops.tick()
        self.assertTrue(self.client.get(path).json()["escalated_at"])
        self.client.post(path + "/remediate")
        self.simulate("memory")
        self.assertEqual(self.client.post(path + "/approve").status_code, 409)

    def test_source_filter(self):
        self.simulate('pool')
        token = self.client.post('/api/keys',json={'name':'reader'}).json()['token']
        self.client.post('/api/ingest',headers={'Authorization':'Bearer '+token},
            json={'events':[{'service':'Order','message':'SDK test','level':'error','latency':900}]}).raise_for_status()
        data = self.client.get('/api/overview?source=ingest').json()
        self.assertEqual(len(data['services']),1)
        self.assertEqual(len(data['series']),1)
        self.assertEqual(len(data['incidents']),1)
        self.assertEqual(data['incidents'][0]['source'],'ingest')
        self.assertEqual(len(self.client.get('/api/logs?source=ingest').json()),1)
        self.assertEqual(len(self.client.get('/api/metrics?source=simulation').json()['services']),6)

    def test_external_data_isolation(self):
        token = self.client.post("/api/keys", json={"name": "test"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        event = dict(service="Cart", level="error", trace_id="abc",
                     message="Connection pool exhausted password=hunter2 test@example.com")
        res = self.client.post("/api/ingest", headers=headers, json={"events": [event]})
        path = f"/api/incidents/{res.json()['incidents'][0]}"
        trace = self.client.get("/api/traces/abc")
        self.assertEqual(len(trace.json()), 1)
        for secret in ("hunter2", "test@example.com"):
            self.assertNotIn(secret, trace.text)
            self.assertNotIn(secret, self.client.get(path).text)
        self.assertEqual(self.client.post(path + "/remediate").status_code, 409)
        with core.db() as c:
            c.execute("UPDATE members SET role='viewer'")
        self.assertEqual(self.client.get("/api/logs").status_code, 403)
        self.assertNotIn("REDACTED", self.client.get("/api/overview").text)
        self.register("other")
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertFalse(self.client.get("/api/traces/abc").json())

    def test_retention_and_clustering(self):
        token = self.client.post("/api/keys", json={"name": "test"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        event = dict(service="custom", message="Job 789 failed", level="error", trace_id="")
        def send(events):
            return self.client.post("/api/ingest", json={"events": events}, headers=headers)
        self.assertEqual(send([event] * 101).status_code, 422)
        first = send([event]).json()["incidents"]
        self.assertEqual(send([dict(event, message="Job 101 failed")]).json()["incidents"], first)
        with core.db() as c:
            org = c.execute("SELECT id FROM orgs").fetchone()[0]
            ops.purge(c, org, "2300-01-01T00:00:00+00:00")
            for table in ("timeline", "incidents", "events"):
                self.assertEqual(c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_readme_checkout_replay(self):
        from examples.send import checkout
        token=self.client.post('/api/keys',json={'name':'checkout'}).json()['token']
        headers={'Authorization':'Bearer '+token}
        ids=[]
        for _ in range(2):
            batch=checkout()
            response=self.client.post('/api/ingest',headers=headers,json={'events':batch})
            self.assertEqual(response.status_code,200,response.text)
            self.assertEqual(response.json()['accepted'],5)
            incident,=response.json()['incidents']
            ids.append(incident)
            trace=self.client.get('/api/traces/'+batch[0]['trace_id']).json()
            self.assertEqual(len(trace),5)
        self.assertEqual(ids[0],ids[1])
        incident=self.client.get('/api/incidents/'+str(ids[0])).json()
        self.assertEqual(incident['service'],'Payment')
        self.assertEqual(incident['occurrences'],2)


class EngineChecks(unittest.TestCase):
    def test_latency_baseline_and_evidence_validation(self):
        from engine import detect, local_choice, rank

        event = dict(service="custom", message="response", latency=240, trace_id="1", level="info")
        self.assertFalse(detect([event], {}, 10))
        anomaly, = detect([event], {"custom": [30] * 10}, 10)
        self.assertIn("Latency spike", anomaly["reasons"][0])
        evidence = ["Connection pool exhausted"]
        candidates = rank("Order", evidence)
        with patch.dict(os.environ, {"SENTINEL_OLLAMA_MODEL": "test"}), patch("httpx.post") as post:
            result = post.return_value.raise_for_status.return_value.json
            result.return_value = {"response": '{"index":1,"line":12}'}
            self.assertIsNone(local_choice(candidates, evidence))
            result.return_value = {"response": '{"index":1,"line":1}'}
            self.assertEqual(local_choice(candidates, evidence), 1)

    def test_structured_redaction(self):
        from redaction import redact
        message = {"api_key": "private", "details": ["Bearer private", "password=private",
                    "private@example.org", "https://u:private@localhost/"]}
        self.assertNotIn("private", str(redact(message)))
