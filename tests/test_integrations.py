"""Offline tests for delivery isolation, retry, adapters and client payloads."""
import hashlib
import hmac
import json
import os
import shutil
import sqlite3
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import integrations as ix
from sdk.sentinel import Sentinel
from ops import Batch


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.c = sqlite3.connect(":memory:")
        self.addCleanup(self.c.close)
        self.c.row_factory = sqlite3.Row
        self.c.execute("CREATE TABLE orgs(id INTEGER PRIMARY KEY)")
        self.c.executemany("INSERT INTO orgs VALUES(?)", [(1,), (2,)])
        ix.init(self.c)
        self.cfg = {"url": "https://example.invalid/hooks", "secret": "fake" * 10}
        self.user = {"org": 1}
        self.enterContext(patch.dict(os.environ, {"SENTINEL_INTEGRATIONS":
                                                 json.dumps({"1": {"webhook": self.cfg}})}))
        self.enterContext(patch.object(ix, "db", return_value=self.c))
        self.enterContext(patch.object(ix, "audit"))
        self.post = self.enterContext(patch.object(ix, "_post"))

    def enable(self):
        ix.toggle("webhook", ix.Toggle(enabled=True), self.user)

    def row(self):
        return ix.settings(self.user)["outbox"][0]

    def test_tenant_isolation_and_signature(self):
        ix.notify(self.c, 1, "opened", "before opt-in")
        self.assertEqual(self.row()["status"], "local")
        self.enable()
        with self.assertRaises(ix.HTTPException):
            ix.toggle("webhook", ix.Toggle(enabled=True), {"org": 2})
        ix.notify(self.c, 2, "private", "other org")
        ix.notify(self.c, 1, "opened", "token=confidential")
        ix.tick()
        self.post.assert_called_once()
        args, kwargs = self.post.call_args
        headers = kwargs["headers"]
        ts = headers["X-Sentinel-Timestamp"]
        expected = hmac.new(self.cfg["secret"].encode(), ts.encode() + b"." + args[1],
                            hashlib.sha256).hexdigest()
        self.assertEqual(headers["X-Sentinel-Signature"], "sha256=" + expected)
        self.assertEqual(json.loads(args[1])["id"], self.row()["id"])
        self.assertEqual(self.row()["status"], "delivered")
        for private in ("confidential", "other org", self.cfg["secret"], self.cfg["url"]):
            self.assertNotIn(private, json.dumps(ix.settings(self.user)))

    def test_retry_and_cancellation(self):
        self.enable()
        ix.notify(self.c, 1, "open", "timeout")
        self.post.side_effect = RuntimeError("private")
        for attempt in range(1, 6):
            self.c.execute("UPDATE outbox SET due=0")
            ix.tick()
            self.assertEqual(self.row()["attempts"], attempt)
        self.assertEqual(self.row()["status"], "failed")
        with self.assertRaises(ix.HTTPException):
            ix.retry(self.row()["id"], {"org": 2})
        ix.retry(self.row()["id"], self.user)
        ix.toggle("webhook", ix.Toggle(enabled=False), self.user)
        ix.tick()
        self.assertEqual(self.row()["status"], "cancelled")
        self.assertEqual(self.post.call_count, 5)

    def test_reclaims_abandoned_work(self):
        self.enable()
        ix.notify(self.c, 1, "open", "timeout")
        self.c.execute("UPDATE outbox SET status='sending' WHERE provider='webhook'")
        ix.tick()
        self.assertEqual(self.row()["status"], "delivered")
        ix.purge(self.c, 1, "9999")
        self.assertFalse(ix.settings(self.user)["outbox"])

    def test_missing_operator_config_stops_pending_work(self):
        self.enable()
        ix.notify(self.c, 1, "open", "timeout")
        with patch.dict(os.environ, {"SENTINEL_INTEGRATIONS": "invalid"}):
            ix.tick()
            self.assertEqual(self.row()["status"], "cancelled")
            self.post.assert_not_called()

    def test_no_accidental_destinations(self):
        with self.assertRaises(ValueError):
            ix.Toggle(enabled=True, url="https://example.invalid")
        with self.assertRaises(ValueError):
            ix._deliver("webhook", dict(self.cfg, secret="short"), {})
        self.post.assert_not_called()

    def test_adapters(self):
        event = dict(id=3, title="opened", message="latency")
        cfg = dict(self.cfg, repo="demo/api", project="OPS", token="fake",
                   email="demo@example.invalid")
        for provider, key in (("slack", "text"), ("discord", "content"),
                              ("github", "body"), ("jira", "fields")):
            ix._deliver(provider, cfg, event)
            self.assertIn(key, json.loads(self.post.call_args.args[1]))
        with patch.object(ix.smtplib, "SMTP") as smtp:
            ix._deliver("smtp", {"host": "example.invalid", "from": "a@example.invalid",
                                 "to": "b@example.invalid"}, event)
            conn = smtp.return_value.__enter__.return_value
            conn.starttls.assert_called_once()
            conn.send_message.assert_called_once()


class ClientTests(unittest.TestCase):
    def test_python(self):
        with self.assertRaises(ValueError):
            Sentinel("http://example.invalid", "fake")
        with patch("sdk.sentinel.httpx.post") as post:
            Sentinel("https://example.invalid", "fake").log("api", "ok")
            self.assertEqual(post.call_args.args[0], "https://example.invalid/api/ingest")
            self.assertEqual(post.call_args.kwargs["json"]["events"][0]["service"], "api")
            self.assertFalse(post.call_args.kwargs["follow_redirects"])
            self.assertTrue(Batch.model_validate(post.call_args.kwargs["json"]).events[0].trace_id)

    @unittest.skipUnless(shutil.which("node"), "Node.js required")
    def test_node(self):
        subprocess.run(["node", "--input-type=module", "-e", """
            import { Sentinel } from './sdk/sentinel.mjs';
            import assert from 'node:assert/strict';
            assert.throws(() => new Sentinel('http://example.invalid', 'fake'));
            global.fetch = async (url, req) => {
              assert.equal(url.pathname, '/api/ingest');
              assert.equal(req.headers.Authorization, 'Bearer fake');
              assert.equal(JSON.parse(req.body).events[0].message, 'ok');
              assert.equal(JSON.parse(req.body).events[0].trace_id, undefined);
              return {ok: true, json: () => 42};
            };
            assert.equal(await new Sentinel('https://example.invalid', 'fake').log('api', 'ok'), 42);
        """], check=True, cwd=Path(__file__).resolve().parents[1])
