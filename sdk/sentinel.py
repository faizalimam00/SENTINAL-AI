"""Server-side telemetry client for Python 3.10+. Requires httpx."""
from urllib.parse import urlsplit

import httpx


class Sentinel:
    def __init__(self, origin, key, timeout=5):
        url = urlsplit(origin)
        local = url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
        if not url.hostname or (url.scheme != "https" and not local) or url.username is not None:
            raise ValueError("Use an HTTPS server origin or local HTTP")
        if url.path not in ("", "/") or url.fragment or url.query or not key:
            raise ValueError("Supply an origin and a nonempty key")
        self.url = origin.rstrip("/") + "/api/ingest"
        self._key = key
        self.timeout = timeout

    def send(self, events):
        response = httpx.post(self.url, json={"events": list(events)}, headers={
            "Authorization": f"Bearer {self._key}", "X-Sentinel": "1",
        }, timeout=self.timeout, follow_redirects=False, trust_env=False)
        response.raise_for_status()
        return response.json()

    def log(self, service, message, *, level="info", latency=0, trace_id=None,
            span_id=None, parent_id=None, cpu=None, memory=None):
        event = dict(service=service, message=message, level=level, latency=latency,
                     trace_id=trace_id, span_id=span_id, parent_id=parent_id,
                     cpu=cpu, memory=memory)
        return self.send([{k: v for k, v in event.items() if v is not None}])
