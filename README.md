# SentinelAI

[![SentinelAI checks](https://github.com/faizalimam00/SENTINAL-AI/actions/workflows/ci.yml/badge.svg)](https://github.com/faizalimam00/SENTINAL-AI/actions/workflows/ci.yml)

**[Launch the demo](https://sentinal-ai.faizalimam580.workers.dev/?demo=1)** · **[Open the trace lab](https://sentinal-ai.faizalimam580.workers.dev/?demo=1#lab)** · [Create a workspace](https://sentinal-ai.faizalimam580.workers.dev/) · [System design](docs/architecture.md)

A checkout takes 3.2 seconds and fails. Gateway, Order and Payment all report errors. Where should the on-call engineer start?

SentinelAI follows parent and child spans, groups repeated errors into incidents, and shows the observations behind each diagnosis. A responder can request a simulated repair, review the outcome of three checkout probes and hand open issues to the next shift.

![Checkout trace with the Payment timeout responsible for 3,102 of 3,218 milliseconds](docs/checkout.svg)

## Try it in two minutes

| Start here | What to do | What to look for |
|---|---|---|
| [Trace lab](https://sentinal-ai.faizalimam580.workers.dev/?demo=1#lab) | Compare **Payment timeout** with **Healthy checkout**. | Five spans produce one Payment finding. The healthy example produces none. |
| [Shift handoff](https://sentinal-ai.faizalimam580.workers.dev/?demo=1#handoff) | Filter by responder, save the handoff, then open the Payment incident. | The brief includes active issues, urgency, ownership and next steps. |
| [Incident queue](https://sentinal-ai.faizalimam580.workers.dev/?demo=1#alert) | Select **Investigate**, **Request remediation** and **Approve simulation**. | A timeline records the checks and the incident moves to resolved. |
| [Rollback exercise](https://sentinal-ai.faizalimam580.workers.dev/?demo=1) | Select **Simulate**, choose **Connection pool exhaustion**, check **Test rollback on failed verification** and approve the repair. | Verification fails. The simulator keeps the previous state and the incident remains open. |

Follow the steps within the app to keep your progress. Opening a new demo link or reloading starts a fresh in-memory workspace. The demo and Cloudflare backend run the [same detection and recovery code](web/engine/operations.mjs).

**Public preview.** Use synthetic data, a test email and a unique password. There is no email verification or password recovery. Never submit customer records, real credentials or production telemetry. The optional supervisor can restart a real process that you launch under it. Use a disposable service to evaluate this feature. No payment is collected.

## Recover a real process

[Open Recovery](https://sentinal-ai.faizalimam580.workers.dev/#recovery) in an owner workspace. Create a monitor, save the one-time key, and run the setup command on the host. A small HTTP service included in the repo exits once so you can observe an actual process restart, a new PID and three successful HTTP probes. Choose manual approval or explicitly enable automatic mode on both the host and dashboard.

[Recovery setup, failure handling and limits](docs/recovery.md) · [Supervisor](supervisor.py) · [Test service](examples/recovery_service.py)

## Bring a trace

The [sample payload](examples/checkout.json) is accepted by both the browser lab and the ingestion API.

- **Without an account** open Trace lab and use **Open file** or paste JSON or NDJSON. Analysis runs in the tab. Imported events never enter the hosted workspace. Supports up to 200 spans and 256 KiB. The report covers the selected trace.
- **With a workspace** sign in, open Settings and generate an ingestion key. Run the sample below. The command prompts for the key without echoing it. Select **SDK events** in the dashboard to exclude generated traffic. Match the printed trace ID under Logs.

```sh
git clone https://github.com/faizalimam00/SENTINAL-AI.git
cd SENTINAL-AI
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r local/requirements.txt

python -m examples.send --dry-run
python -m examples.send --cloudflare
```

The second command sends five **synthetic** spans to the hosted preview. Repeat it to see the occurrence count increase while the incident is active. Each run gets a fresh trace ID. See the [integration guide](docs/integrations.md) for Python, Node.js, GitHub, Jira, Slack, Discord, SMTP and signed webhooks.

## Run locally

After installing the dependencies above, start one process with Python 3.12 and SQLite 3.35 or newer.

```sh
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Open [the local dashboard](http://127.0.0.1:8000/) or [the API schema](http://127.0.0.1:8000/docs). Register a local workspace and issue a local key. Run `python -m examples.send` in a second terminal with the virtual environment active. A key from Cloudflare will not work on localhost.

No Docker, Kubernetes, GPU, paid model API or frontend build step is required.

## How investigation works

```mermaid
flowchart TD
  A["SDK batch or checkout simulation"] --> B["Validate events and mask sensitive fields"]
  B --> C["Score each service"]
  C --> D["Correlate parent and child failures"]
  D --> E["Group recurring incidents"]
  E --> F["Rank causes and cite evidence"]
  F --> G{"Source"}
  G -->|SDK| H["Human investigation"]
  G -->|Simulator| I["Request and approve a runbook"]
  I --> J{"Three probes pass?"}
  J -->|Yes| K["Resolve and export postmortem"]
  J -->|No| L["Roll back and keep open"]
```

- **Detection** combines error rate, p95 latency, resource pressure, historical latency deviation and an Isolation Forest trained on synthetic healthy observations. A rule can trigger even when the model considers the sample normal.
- **Correlation** uses span relationships to suppress upstream symptoms. A normalized error fingerprint groups recurrences by workspace, service and source. Trace lab scores each trace separately, without a stored historical baseline.
- **Diagnosis** ranks known signatures with evidence references. Unfamiliar errors remain unconfirmed. Scores are heuristic and are not calibrated probabilities.
- **Optional model review** uses a loopback Ollama model named in `SENTINEL_OLLAMA_MODEL` when the local edition is running. Its response must reference an existing candidate and supporting evidence. A busy or unavailable model falls back to the deterministic ranking.
- **Simulation approval** is bound to the current revision. Real restarts use a separate owner policy and scoped monitor credential. Replacing a simulation invalidates previous pending requests. No model can execute commands against your infrastructure.

## Choose a runtime

| Capability | Browser demo | Cloudflare preview | Local edition |
|---|---|---|---|
| Storage | Temporary tab state | SQLite-backed Durable Object | SQLite with WAL |
| Detection | 16-tree JavaScript model | 16-tree JavaScript model | 48-tree scikit-learn model |
| Telemetry | Simulated | Simulator, SDK and supervisor | Simulator, SDK and supervisor |
| Recovery | Simulation only | Supervised restarts and simulation | Supervised restarts and simulation |
| Notifications | In-memory history | Workspace delivery history | Persistent outbox and optional providers |
| Model review | Evidence rules | Evidence rules | Evidence rules and optional Ollama |

The hosted preview shares one Durable Object and retains a rolling window of up to 200 events, 40 incidents and 120 samples. The response timer and simulation advance on access. See [limits, role permissions and production gaps](docs/architecture.md) before evaluating the system for production.

## Verification

Use Node 24 alongside the Python environment.

```sh
python -m unittest discover -s tests -v
node --test tests/*.mjs
python benchmark.py
python load_check.py
```

[CI](.github/workflows/ci.yml) also exercises Chrome on desktop and mobile layouts, including a report download, simulated recovery, SDK filtering in a local test workspace and a read-only check of the deployed demo. The public demo check changes only temporary browser state.

| Check | Development result | Interpretation |
|---|---|---|
| Synthetic replay | 140 of 140 predefined faults detected, zero alerts on 20 healthy traces | Closed-set regression check. The ranker and simulator share signatures. |
| Model export | 150 JavaScript scores compared to the reference Python model | Numerical agreement with the compact trained model, not production accuracy. |
| Local load | 1,000 events across 20 batches and four threads, then HTTP 429 | The Free quota was enforced in an isolated ASGI test. |

[Architecture and limits](docs/architecture.md) · [Backup, restore and deployment](docs/operations.md) · [SDKs and delivery adapters](docs/integrations.md) · [Test suite](tests)
