# Runtime executable: isolated composition and private control API

## Current scope

The existing `zawertun-runtime-inspector` executable now has a restricted
`--exercise-php-runtime /var/run/docker.sock` mode. It is an executable integration
of the real components, not another fake operations/recovery implementation and
not a production deployment mode. It requires the GitHub-hosted disposable lab,
its private canonical `/tmp/zh-php-adoption-*` directory and marker, exact approved
image/container/network IDs and labels, one initially stopped PHP project,
no other managed companions, and the named lab PostgreSQL database over its
private Unix socket. A missing or mismatching guard rejects before mutations.

The existing `scripts/test-runtime-docker.sh` owns the disposable resources and
runs it after the PHP HTTP/kernel-profile test. Do not copy its opt-in flags to
an installation. The script refuses normal workstation/server execution.

## Connected components

The executable acquires the shared writer lock before discovery, collects actual
PostgreSQL intents with SQLx, verifies the full discovered fleet with independent
policy, rechecks Docker/DB observations, constructs `PreparedRuntime`, reads real
Linux/cgroups-v2/PSI metrics through the reservation ledger, recovers from the
real intent store and activates `DurableCommands` after stopped-fleet quiescence.

It exercises wake, an active HTTP lease, durable manual stop through the real
private Unix HTTP API and kernel peer credentials, protection of the
active workload during drain, lease release, supervisor-confirmed stop and denied
automatic wake of the manually stopped project. It checks final PostgreSQL intent
and actual Docker stopped state. Resource-pressure refusals get a bounded retry
under the same policy; a failed check never raises thresholds or reports success.
An uncertain failure requires the independent fixture cleanup before reuse.

Success prints counts only:

```text
php_runtime_exercised=1 writer_ready=false host_attestation=false
```

This single-PHP/no-companion lab does not establish mixed production-fleet
handoff, surviving SSH/terminal/background sessions, HDD performance, 300-site
capacity, production host attestation or SELinux/RHEL compatibility.

## Private desired-state API

`runtime_api::router(commands, backend_uid)` accepts an already recovered and
activated coordinator. The listener must be a private mode0600 Unix socket in a
trusted mode0700 directory and use
`into_make_service_with_connect_info::<runtime_api::UnixPeer>()`.
Every request requires the actual kernel Unix peer UID to equal the configured
backend UID; missing credentials, a TCP listener without the Unix adapter and
spoofed UID HTTP headers are refused. User-facing Microsoft authorization remains
the backend's responsibility before forwarding actor and owner identities.

Only these operations are implemented:

```text
POST /v1/projects/{project}/owners/{owner}/enable
POST /v1/projects/{project}/owners/{owner}/stop
{"actor":"canonical-uuid","epoch":"canonical-uuid","revision":0}
```

The version is an explicit PostgreSQL CAS. Enable admits later wake; it does not
start Docker by itself. Stop can return `draining` while an existing activity
lease protects the running container. The supervisor completes that manual stop.
There is deliberately no public wake/token endpoint: operation completion and
surviving connections need a complete lease protocol before remote use.

JSON is limited to4KiB and exact known fields. The router has32 concurrent HTTP
slots, a15second deadline and no-store responses; accepted coordinator work
outlives HTTP cancellation. After a timeout reload durable intent/version and
reconcile an uncertain outcome. Do not blindly retry the previous CAS.

The API remains outside production listeners and proxy routes. Rolling back these
commits requires no data conversion: default read-only mode and the existing Node
broker deployment are unchanged. Never roll back by admitting a second writer
while an accepted operation or old session remains uncertain.
