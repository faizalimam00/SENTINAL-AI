# Integrations and telemetry

## Start locally

Incident notifications are recorded with the incident transaction. Every workspace gets a local history by default. No outbound calls occur until the operator supplies a destination for the workspace and an owner or admin enables it. The admin API at `GET /api/integrations` lists the latest 50 deliveries and the configured and enabled flags. Configuration means a nonempty settings object exists, without a connectivity check. Credentials and endpoint URLs stay on the server.

## Configure delivery

Use the numeric `org` returned by `GET /api/me` for the intended workspace. Store `SENTINEL_INTEGRATIONS` as a JSON string in the deployment secret manager. The example shows the structure for organization 42. Include only providers you use and replace all placeholders. Remove obsolete mappings before restoring or reusing database IDs.

```json
{
  "42": {
    "github": {"repo":"org/repo","token":"REPLACE"},
    "jira": {"url":"https://example.atlassian.net","project":"OPS","email":"bot@example.org","token":"REPLACE","issue_type":"Task"},
    "slack": {"url":"https://hooks.slack.com/services/REPLACE"},
    "discord": {"url":"https://discord.com/api/webhooks/REPLACE"},
    "smtp": {"host":"smtp.example.org","port":587,"username":"bot","password":"REPLACE","from":"bot@example.org","to":"ops@example.org"},
    "webhook": {"url":"https://receiver.example.org/alerts","secret":"REPLACE"}
  }
}
```

Restart all workers with the same configuration. Use HTTPS destinations that accept direct POSTs without redirects. SMTP requires STARTTLS and supports relays without credentials when username and password are omitted. GitHub and Jira Cloud create a separate issue for each notification, including resolution. Grant the bot permission to create issues only in the destination project. Keep destinations private. The title and message pass through best-effort masking, which cannot guarantee removal of all sensitive data.

Enable each provider with an admin session and `PATCH /api/integrations/slack` using `{"enabled":true}`. Replace `slack` with the provider name. Include `X-Sentinel: 1` and JSON content type on mutations. Only new notifications are queued. Disabling cancels outstanding work, although a request already in flight may complete. Disable before changing a destination to avoid routing old pending jobs to the new recipient.

The worker claims up to ten deliveries per tick with a two-minute lease. Failures retry after approximately 30, 60, 120 and 240 seconds. After five failed attempts, an admin can restart delivery with `POST /api/integrations/{id}/retry` and `{}`. Delivery can repeat if a worker exits after sending but before saving success. Use the stable delivery ID to deduplicate. Retention cleanup also removes expired pending records.

### Signed webhook

Use an independent random key of at least 32 bytes per organization. The UTF-8 JSON body contains `id`, `title`, `message` and `created_at`. Verify the exact bytes before decoding, reject stale timestamps and deduplicate IDs per sender and organization. Return a 2xx response after accepting the delivery.

```python
import hashlib
import hmac
import time

def verified(headers, raw_body, secret):
    timestamp = headers.get("X-Sentinel-Timestamp", "")
    if not (timestamp.isascii() and timestamp.isdigit() and len(timestamp) <= 12):
        return False
    if abs(time.time() - int(timestamp)) > 300:
        return False
    signed = timestamp.encode() + b"." + raw_body
    expected = "sha256=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), headers.get("X-Sentinel-Signature", "").encode())
```

## Ingest telemetry

Use an ingest key in a server process. Keep it out of browser bundles and source control. Supply the server origin without a path, using HTTPS or loopback HTTP for development. The clients use a five-second timeout by default and refuse redirects. They surface errors to the caller and do not automatically resend ambiguous requests. Avoid sending personal data or secrets in event fields.

Python with `httpx` installed, from the repository root

```python
import os
from sdk.sentinel import Sentinel

client = Sentinel("http://127.0.0.1:8000", os.environ["SENTINEL_KEY"])
client.log("checkout", "Order accepted", latency=37, trace_id="order-7")
```

Node.js 20 or newer, from an ES module in the repository root

```js
import { Sentinel } from './sdk/sentinel.mjs';

const client = new Sentinel('http://127.0.0.1:8000', process.env.SENTINEL_KEY);
await client.log('checkout', 'Order accepted', {latency: 37, trace_id: 'order-7'});
```

Both clients also accept `send(events)` with an array of 1–100 objects on Free or 1–200 on Team containing `service`, `message`, `level` (info, warn or error), `latency` in milliseconds and optional `trace_id`, `span_id`, `parent_id`, `cpu` and `memory` (percentages). Omit the trace ID to generate a new one on the server. The server derives workspace identity from the bearer key.
