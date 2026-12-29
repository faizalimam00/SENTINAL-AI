# Supervised service recovery

A supervisor runs on the machine that hosts your service. It starts one foreground process, checks its loopback health endpoint and uses outbound HTTPS to contact SentinelAI. The service command, local URL and logs stay on the host. The dashboard receives a label and health state. Choose a label without customer or infrastructure secrets.

Use an isolated, noncritical service for evaluation. The public preview has no MFA or account recovery. Restarting can interrupt requests or lose in-memory state. Do not attach a database, payment processor, production workload, or a process already managed by another supervisor.

## Try a restart on macOS or Linux

1. From a checkout of the repository, activate the [Python environment](../README.md#bring-a-trace). The supervisor only needs Python 3.12 and httpx.
2. Sign in to [Recovery](https://sentinal-ai.faizalimam580.workers.dev/#recovery) as the workspace owner. Create a monitor named **checkout**. Keep the monitor key private. It is separate from an ingestion key.
3. From the repository root, start the disposable example. Paste the key at the hidden prompt. The supervisor starts the service for you.

```sh
python supervisor.py --origin https://sentinal-ai.faizalimam580.workers.dev \
  --service checkout --health http://127.0.0.1:8765/health --allow-auto \
  -- python examples/recovery_service.py
```

4. Choose **Enable auto** in Recovery for hands-free recovery. For a human decision, leave the default **manual** policy and wait for **Approve one restart**. The approval expires after 60 seconds. To prohibit automatic recovery at the host, omit `--allow-auto`.
5. Visit [the local health URL](http://127.0.0.1:8765/health) to see the PID. The example exits after 35 seconds. The supervisor detects the outage, obtains a single restart authorization and checks the replacement. Refresh the health URL to see its new PID. Find the incident and verification timeline using **Supervised services** in the dashboard.
6. **Pause** prevents new authorizations. **Revoke key** disconnects the supervisor permanently. Neither cancels an already dispatched restart. Press Ctrl+C in the foreground terminal to stop the supervisor and its child. The marker file `.recovery-once` prevents repeated example crashes. Use a new path with `--marker .recovery-once-2` on the example command for another exercise and observe the cooldown.

For a completely local run use the local workspace and omit `--origin`. For your own disposable app, replace the command after the separator with its foreground executable and arguments. Use a dedicated port and a readiness path that returns HTTP 2xx only when functional. Use one monitor key per process. Run as an unprivileged user. The supervisor removes SENTINEL_ variables from the child's environment. Use a trusted local service account and protect its other environment variables.

## Behavior and limitations

- The host needs to stay on. The Cloudflare dashboard cannot boot a host or recover a stopped supervisor. No inbound tunnel is required.
- Startup grace is 15 seconds. Three consecutive failed checks at five-second intervals qualify an outage. Reports normally arrive every 15 seconds. A missing heartbeat alone never authorizes a restart.
- The workspace owner can authorize a restart for a recent open incident. Automatic mode needs the owner's policy and the local flag. A healthy service, missing authorization or an unreachable controller prevents a new restart.
- The local supervisor rechecks health immediately before acting. It terminates only its own child and waits up to eight seconds. It refuses to adopt an occupied port or force-kill a stuck process. Use a single foreground process without daemonization or hot reload.
- Verification requires three successful probes within the verification window. Both controller and host enforce a ten-minute cooldown. A failed attempt locks retries until the host reports stable health. Inspect logs locally. There is no software-version rollback for a real process.
- A lost authorization response can leave a restart unconfirmed. A later down report after three minutes marks the action failed. When telemetry stops, the dashboard shows the last check-in as offline. Revoking the credential prevents further reports.
- Monitor keys are bearer credentials. Treat them like secrets. They can report health for one label, never request a different executable or read other workspace data. Host-supplied health results are trusted. Ordinary SDK events and model output cannot initiate restarts.
- Monitor routes use the same session controls as the dashboard for configuration. Only owners can create, update or revoke. Engineers and above can list monitors. Up to ten monitors per workspace. Monitor traffic is limited to 30 heartbeats per minute per key.
