# Architecture, limits and release status

## Request path

The same browser modules talk to either a JavaScript Worker or the local FastAPI service. They never forward telemetry between environments. The explicit demo uses temporary browser state and the Worker’s own operations module. Trace lab parses up to 200 spans in the tab without sending the input to the API. The ingestion and simulation data source filters apply to metrics, incidents, logs and handoffs. They do not change authorization or expand retention. Dashboard refreshes use 15-second polling while visible. Traces link span and parent IDs. Times are stored in UTC and displayed in the browser's locale.

| Layer | Local | Hosted preview |
|---|---|---|
| Runtime | FastAPI, synchronous SQLite connections with WAL, periodic tasks | Worker, single SQLite-backed Durable Object with serialized requests for all tenants |
| Identity | scrypt passwords, opaque 12-hour cookie, hashed invites and ingestion keys | Web Crypto PBKDF2 passwords and opaque 12-hour secure cookie, hashed invites and keys |
| Detection | Batch p95, resource and error thresholds, historical z-score, 48-tree Isolation Forest | Same signals with compact 16-tree forest from export_model.py |
| Investigation | Signature matching, similar same-workspace incidents and optional loopback Ollama review | Evidence ranking and same-workspace incident retrieval. No LLM calls |
| Simulation | In-process checkout spans generated every 10 seconds | On-demand simulation tick when a request arrives after 10 seconds |
| History | Hourly retention, up to 100k events per org after purge, 300 timeline entries per incident | Rolling window up to 200 events, 40 incidents, 30 timeline entries, 120 samples and 800 KB of operations state |
| Notifications | Local outbox plus six optional adapters with retry | Local delivery history only |
| Data access | Organization filter on each resource, one membership per account | Separate tenant records under one Durable Object, one membership per account |

Free retention can be set to 1–7 days and Team to 1–90. Cloudflare window caps can drop rows sooner. Operational data is pruned on access in the Worker. These settings are not a guarantee of full erasure from backups, account records, audits or provider logs.

## Permissions and API limits

| Role | Additional rights |
|---|---|
| Viewer | Read overview and incident summaries |
| Analyst | Read logs and traces, comment and investigate |
| Engineer | Simulate, assign, change severity and status, request simulated recovery |
| Admin | Approve or reject, manage keys, integrations, retention and members, inspect audit log, export |
| Owner | Manage real recovery policies and change the simulated plan |

Approval allows self-approval for a single-person simulation. Owners can separately pair a [process supervisor](recovery.md). The host can restart only its own foreground child. A session is scoped to its workspace. Ingestion tokens cannot use dashboard routes. Invite codes expire after 24 hours. Use a new email address per invited member. These are local account identifiers, not verified identities.

| Endpoint group | Limit |
|---|---|
| Registration | 5 per IP per 15 minutes |
| Sign-in | 5 per IP and email per 15 minutes, including successes, plus aggregate IP limits |
| Session reads / writes | 120 / 60 per user per minute |
| Ingestion | Free 100 per batch and 1,000 events/min/org. Team 200 and 3,000 |
| Manual investigations / exports | 5 of each per minute per organization |
| Body | 1 MiB local, 256 KiB Worker. Supply Content-Length |
| API keys | 20 active per organization |

## Delivery by phase

1. **Foundation.** Modular services, API contracts, fixtures, tests and deployment config. Used browser-native ES modules and SQLite to avoid extra services on a 16 GB laptop. No PostgreSQL, DuckDB, React or Redis dependency.
2. **Identity.** Registration, sessions, organizations, one-time invitations, five roles, token rotation and audits. No SSO, MFA or password reset.
3. **Interface.** Dashboard, service dependencies, incident table, shift handoff, local trace lab, span duration charts, source filters, theme, command search, notifications and settings.
4. **Simulation.** Seven injectable checkout faults plus healthy traffic. Six logical services share one process. There is one active simulation fault per workspace.
5. **Observability.** JSON ingestion, structured events, resource metrics, traces, redaction and retention. Polling replaces a permanent streaming connection. Redaction is best effort.
6. **Detection.** Isolation Forest, thresholds, latency baselines, span correlation and fingerprint deduplication. Thresholds need tuning against real data.
7. **Investigation.** Ranked causes, numbered evidence, similar incidents, optional local model validation. Scores are heuristic. Retrieval is by service and incident fingerprint, without a vector database.
8. **Incident response.** Assignment, P0–P4 severity, comments, timeline, postmortems, escalation and mean duration metrics. Unacknowledged incidents escalate once after 1, 5, 15, 60 or 240 minutes. Detection time starts at receipt. The hosted preview processes escalation on access.
9. **Recovery.** Request, approval, probe verification and rollback against a matching simulated revision. A separate host supervisor checks one real process, restarts it under explicit policy and reports verification or lockout.
10. **Integrations.** HTTP API, two server-side SDKs and local delivery adapters. Provider tests use mock transports. No provider credentials ship with the repository.
11. **Workspace administration.** Quota tiers, retention, local AI toggle, key control, export and usage history. Billing is simulated. The cloud preview has no external integrations or billing.
12. **Release.** Regression, tenancy, recovery and bounded load checks, Worker deployment, local backup and restore. Production gates still include independent security review, identity verification, production data evaluation, off-site hosted backups, tenant sharding, longer load trials, operational monitoring and incident response ownership.

## Extending the model

Run `python export_model.py` with the pinned scikit-learn version to regenerate the small isolation ensemble. The parity test compares 150 model scores between JavaScript and Python. Run both test suites before committing. The isolation score is one signal, and an unfamiliar error should remain unconfirmed when the signature list has no evidence.
