# SentinelAI

[Live workspace](https://sentinal-ai.faizalimam580.workers.dev/) · [Explore without signing up](https://sentinal-ai.faizalimam580.workers.dev/?demo=1) · [Integration guide](docs/integrations.md) · [Architecture and release status](docs/architecture.md)

Investigate a failed checkout across Gateway, Auth, Order, Payment, Inventory and Shipping. An anomaly detector groups symptoms by trace, ranks possible explanations and links the evidence. An operator can request a simulated repair, review the timeline, test a rollback and export a postmortem.

**Public preview. Use synthetic data and a unique test password.** This is an engineering portfolio build. It has no email verification, account recovery or contractual uptime guarantee. Never send customer records, production logs, payment data or credentials. Free and Team are quota simulations with no checkout. The browser demo runs on fixtures and resets when reloaded.

## Try a real investigation

1. Register a test account to create a persisted workspace. Open **Simulate** and choose **Connection pool exhaustion**.
2. Inspect the Order incident. Follow its trace, compare the evidence with the hypothesis, then select **Investigate**.
3. Select **Request remediation**. A workspace owner or admin can approve it. The simulator runs verification probes. No command runs against a real service.
4. Repeat with **Test rollback on failed verification**. Compare the timeline with the successful recovery. A new simulation supersedes earlier pending actions.
5. Use **Settings** to issue an ingestion key. The key is only shown once. Send synthetic events with the Python or JavaScript SDK. External incidents have no executable runbook.

## Local edition

Use Python 3.12, SQLite 3.35+ and a single process. Node 24 is used for tests and the JavaScript SDK. No containers, paid API, GPU, or JavaScript build step.

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r local/requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Open [localhost](http://127.0.0.1:8000/) and [interactive API docs](http://127.0.0.1:8000/docs). For session writes include the header `X-Sentinel: 1`. The ingestion endpoint takes an ingestion key instead. No shared default login. Accounts and data are independent of Cloudflare.

The local detector trains a 48-tree Isolation Forest on a synthetic healthy baseline, then checks thresholds, dynamic latency baselines and child spans. When a local Ollama server already has a suitable model, set `SENTINEL_OLLAMA_MODEL` to its installed name before startup. **Investigate** then asks it to select a candidate with a valid evidence reference. A busy or unavailable model, unsupported evidence or invalid JSON falls back to deterministic ranking. No model can invoke a runbook.

## Check the release

```sh
python -m unittest discover -s tests -v
node --test tests/*.mjs
python benchmark.py
python load_check.py
```

The benchmark replays 20 healthy traces and 20 per predefined fault. All 140 known faults were detected with the expected top signature and no alert on the 20 healthy traces in the development run. The simulator and ranker share signatures. This measures regression behavior, **not generalization to real incidents**. The load check uses a temporary database and four local client threads. It includes cold model startup, excludes the network and verifies the 1,001st event gets a 429.

## Operations

- Set `SENTINEL_DB` to a persistent private path (default `sentinel.db`). The process initializes schema v1 at startup. Restrict OS file access. For a local operator, create the owner first, then restart with `SENTINEL_INVITE_ONLY=1` to close new organization registration.
- Keep loopback binding. If adding your own HTTPS proxy, configure `SENTINEL_HOSTS` as comma-separated hostnames and `SENTINEL_HTTPS=1`. Do not expose the development server directly.
- Run `python maintenance.py backup sentinel.db /private/path/backup.db`. Store snapshots encrypted and keep them outside the repo. Stop the server before switching databases. Restore a trusted copy with `python maintenance.py restore /private/path/backup.db recovered.db`. Start with `SENTINEL_DB=recovered.db`. Existing destination paths are refused. Restore clears sessions, invitations and ingestion keys. Leave integrations disconnected until confirming destinations, queued deliveries and member access.
- Cloudflare runs the Worker and serves the web directory from the same origin. The repository is connected to Cloudflare Workers Builds on main using `npx wrangler deploy`. The SQLite-backed Durable Object uses migration v1. Review the Actions checks and deployment status separately. Cloudflare deploys independently of the checks. For a rollback, select the previous compatible Worker version and verify `/api/health`, sign-in, and a synthetic trace. Reverting code does not undo stored data changes.
- Local snapshots do not back up the hosted runtime. The Settings export provides a bounded JSON incident, event and audit extract. It is not a database backup.
