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
There is no public wake endpoint. The private activity protocol below is wired
into the same isolated executable; real gateway/SFTP/terminal consumers are not
yet attached to it in production.

JSON is limited to4KiB and exact known fields. The router has32 concurrent HTTP
slots, a15second deadline and no-store responses; accepted coordinator work
outlives HTTP cancellation. After a timeout reload durable intent/version and
reconcile an uncertain outcome. Do not blindly retry the previous CAS.

The API remains outside production listeners and proxy routes. Rolling back these
commits requires no data conversion: default read-only mode and the existing Node
broker deployment are unchanged. Never roll back by admitting a second writer
while an accepted operation or old session remains uncertain.

## Private activity protocol

All paths below share the same kernel peer-UID gate and canonical project/owner
identity. User code never sees the private socket or activity token.

```text
POST /v1/projects/{project}/owners/{owner}/activity/reserve
{"kind":"http"}
POST /v1/projects/{project}/owners/{owner}/activity/{token}/start
GET  /v1/projects/{project}/owners/{owner}/activity/{token}
POST /v1/projects/{project}/owners/{owner}/activity/{token}/complete
```

Kinds are http, sftp, terminal and background (also applicable to authorized file
writes/build work). Reserve rechecks the recovered target and fresh durable
admission before allocating a server-generated UUID. It does not start Docker.
Limits are 256 global entries, 32 per owner and 16 per project. Only unused Reserved entries
expire after60seconds. Start accepts an existing token exactly once, detaches an
owned bounded worker and performs guarded wake followed by lease acquisition.
The caller must observe active before starting its actual operation.

Duplicate Start and lost ACK do not duplicate launches. Starting, Active and
ambiguous Failed entries never expire because a timer or disconnected request is
not evidence that work ended. Busy/ResourceDenied results guaranteed to precede
Docker mutation may retry for at most60seconds under the same resource policy;
a safe final rejection can be explicitly completed. Ambiguous failure is retained
for independent recovery, with the core's uncertainty fence preserved.

Complete only releases an Active lease when the trusted backend confirms the
whole underlying operation has ended, including upstream work after a client
abort. It may also cancel an unused reservation or acknowledge a safe rejection.
Starting/ambiguous Failed completion is denied. Removed/unknown tokens cannot be
started again; Start never allocates a new token. The activity book belongs to
the coordinator and is also retained by its supervisor, so dropping/restarting an
HTTP listener does not release live activity.

This is fail-closed in-memory bookkeeping. Backend crashes with lost activity
identities require independent recovery; there is no automatic expiration of
possibly active work. A manager restart still requires quiescence/reconciliation
before activation. No claim is made that real user SFTP/terminal/PHP gateway
traffic has already been migrated to this protocol.

The executable lab now uses real Unix HTTP Reserve/Start/Status/Stop/Complete.
Its HTTP-kind activity is a coordination marker protecting an actual running PHP
container, not a full gateway proxy/load test. Existing real PHP HTTP and kernel
checks remain separate and enabled.

## Durable provisioning and rollback boundary — 2026-12-07

The existing backend now writes generation-fenced private runtime configuration
before Docker mutation, pins approved image identity and replaces only the
freshly claimed immutable old container. Publication rechecks account, owner
and project state. Ambiguous results retain resources for independent recovery;
backend restart does not prove that an old operation ended.

This changes the rollback preconditions stated earlier: preserve the additive
private configuration table and all pending/uncertain project records. Quiesce
the sole writer and independently reconcile interrupted provisioning before
starting an older backend whose startup cleanup could remove those projects.
Take and verify a protected backup and perform restore/rollback on staging first.
No automatic production rollback or full acceptance is claimed. Rust still
requires integration with this new private PHP policy source.

The transport now selects a supported local daemon API in 1.44..1.53 after
GET /version and explicitly prefixes every actual request URI. This addresses
Bollard 0.21.1 URI joining, which dropped its constructor's version prefix.
Incompatible API ranges fail before returning a mutable client.

## Backend activity client

Use one runtimeActivityClient instance per trusted backend process with a
private absolute socket path. The current adapter requires a same-UID socket
with mode 0600 in a private 0700 directory under a trusted path. It rejects
symlinks, malformed IDs and more than 32 pending acquisitions per instance.
The backend must authorize the user and obtain the owner from trusted state.

An uncertain Start is queried using the same token. A handle is returned only
for a confirmed active lease. Call confirmFinished only after observing that
the underlying operation finished. Lost completion acknowledgements require
recovery. No public route, Docker fallback or production activation is added.

Install apps/backend dependencies and run the cross-language check from
the repository root with

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector --lib backend_activity_over_unix -- --ignored
```

This separate CI command requires Node and tsx. The Rust fixture uses the
real Axum Unix listener and peer credentials with in-memory container and
desired-state implementations.
