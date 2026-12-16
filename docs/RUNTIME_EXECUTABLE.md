# Runtime executable: isolated composition and private control API

## Current scope

The existing `zawertun-runtime-inspector` executable now has a restricted
`--exercise-php-runtime /var/run/docker.sock` mode. It is an executable integration
of the real components, not another fake operations/recovery implementation and
not a production deployment mode. It requires the GitHub-hosted disposable lab,
its private canonical `/tmp/zh-php-adoption-*` directory and marker, exact approved
image/container/network IDs and labels, one initially stopped PHP project,
one stopped native SFTP companion, and the named lab PostgreSQL database over its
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

This single-PHP lab does not establish mixed production-fleet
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
Limits are 256 global entries, 32 per owner and 16 per project. Unused reservations
expire after 60 seconds. A confirmed rejection holds no lease. The client
normally acknowledges it immediately. If the acknowledgement is lost, the
manager reclaims that record on demand 90 seconds after rejection. This
exceeds the client's 65-second polling window and requires no periodic scan.
Start accepts an existing token exactly once, detaches an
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

## Managed terminal transport

The optional second argument of routes() injects the runtime client. A managed
session never retries a refused shell via Dockerode. The normal server still
calls routes(app) until the full fleet has an exclusive writer and verified
recovery. There is no public setting to turn the test executable into a daemon.

1. Authenticate the actor and check terminal permissions against the current
   database rows. Bind the session to actor, role, owner, project, runtime,
   execution mode and container. A mismatch closes the session.
2. Reserve and start one terminal activity through control.sock. Recheck
   permissions after wake. If the operation is cancelled before attachment,
   return the unused reservation.
3. Connect to terminal.sock alongside control.sock. Both sockets must be private
   and accessible only to the backend and manager. The terminal listener checks
   the kernel peer UID, reads exactly three binary UUIDs (project, owner and
   token) and claims the active terminal entry under the activity book lock.
   A token can be attached once. A concurrent generic completion can only win
   before attachment. A lost acknowledgement must never trigger a second shell.
4. Rust checks the approved target and resolves the pinned container. Bollard
   creates a fixed unprivileged shell as 1000:1000 in /var/www/html. The local
   root-owned Docker socket handles the TTY upgrade with the negotiated API
   version and an 8192-byte response header limit. The manager uses raw bytes
   for the TTY because this stream does not use Docker log framing.
5. The manager sends one byte with value 1 after successful attachment. Output
   follows as raw bytes. Input uses an unsigned big-endian 16-bit length up to
   8192 bytes. Zero denotes a resize with two more 16-bit values for columns
   (20–300) and rows (5–100). The backend cannot select an executable, user,
   Docker ID or arbitrary Docker operation on this socket.
6. Closing the frontend disconnects I/O. Only a matching Docker exec ID and
   container ID with Running=false and a numeric exit code allow release after
   launch. Read-only inspection retries for up to 60 seconds with exponential
   backoff capped at two seconds. A mismatch or timeout keeps the lease
   and prevents a clean drain report. An independently running descendant
   needs separate tracking. No process tree guarantee follows from exec exit.

The listener caps accepted session tasks at 32, including pending handshakes,
and closes excess connections. Shutdown drops the listener and waits for
accepted tasks. A terminal drain report covers only those tasks. It cannot
authorize clearing the crash fence or replacing the platform writer.

The hosted test uses a disposable PostgreSQL intent, real PHP container and
private Fastify WebSockets. The lab backend process still runs on a Docker
capable runner. Even when the managed path avoids Dockerode, the test does
not demonstrate host-level denial of Docker access to the production backend.

## Fenced restart diagnostics

Both extra executable modes require the same disposable CI identity checks
as the exercise, an existing recovery marker, and exclusive writer ownership.
Neither clears the marker. Only the original creator can request clearance,
which still requires independent quiescence. Opening a recovery witness checks
file type, owner, mode, link count, device, inode and exact marker contents.
Replacing the marker or modifying its contents invalidates the witness.

- `--audit-stopped-recovery` expects the fixture's manual stop in PostgreSQL
  at revision 1 and both PHP and native SFTP stopped. It rebuilds the resource
  ledger and pending controller, verifies the intent again, then drops the
  pending controller without accepting work.
- `--audit-pending-stop` diagnoses a running PHP process with a committed manual
  stop and a stopped SFTP companion. The normal audit continues to reject this
  combination. The diagnostic requires the precise account-state refusal after
  checking resources and networks on both observations. It verifies the
  companion, database records and marker again. It cannot issue commands or
  produce an activatable fleet.

Every recovery plan now finishes with one bounded PostgreSQL statement after
the Docker reads, comparing the original ordered intents with current owners,
eligibility, desired state, epoch and revision. The query reads at most the
expected count plus one, up to 10,001 rows. This detects inserts behind a page
cursor and changes during inspection. Concurrent changes after the statement
remain possible. The exclusive handoff and per-operation checks still apply.

Just before a stop, the pinned Docker adapter inspects the exact target again.
A nonempty ExecIDs list on a verified running container vetoes the stop. The
reservation remains charged, the lifecycle returns to running and a pending
manual stop can retry. An empty list cannot establish that detached children,
network sessions or background work have finished.

### Reproduction

Run the rust-docker-adoption job on a disposable hosted runner. Its script
pauses a recovered reader while it holds the writer lock, checks rejection of
a second reader, kills the paused process and reopens the original fence.
The harness separately starts its own PHP fixture while preserving manual stop
in PostgreSQL. It verifies the same shell responds before and after the
diagnostic and compares container PID and start time. Only the harness stops
the fixture. A final audit checks that stopped state is recoverable again.
The interruption targets the reader during reconstruction. It does not cover
a kernel reboot, a manager killed during a Docker mutation or unattended
reactivation of surviving services.

## Background processes before a PHP stop

The pinned Bollard adapter checks Docker exec sessions first. When a running
container has no registered exec, it also requests PID, parent PID and command
name through the Docker top API. This happens only on the stop path. There is
no periodic process scan of every hosted project. The request uses the
existing inspection semaphore and a five-second timeout. Process names and
command lines are never written to the manager log.

The current PHP image runs nginx as PID 1 with one worker and an ondemand
PHP-FPM master. The guard checks the host PID from container inspection and
requires those three processes with the expected parent relationships. An
extra PHP worker, orphaned shell child or unrecognized process layout delays
shutdown. An unavailable Docker API cannot authorize a stop. A delayed stop
keeps the existing reservation. The supervisor includes late activity in
its deferred count and continues to other projects. Automatic sleep waits
another idle interval before retrying. Manual drain can retry on the next sweep.

The guard is conservative. A changed image, different process names or an
incompatible ps implementation may prevent sleep. Inspect the approved image
and process layout before changing policy. A point-in-time process list cannot
prove quiescence. It cannot cover a fork after observation, processes outside
the container or tasks that outlive the observed executable by other means.
Existing activity leases, exclusive writer ownership, and recovery fences
are still required. The production backend entry point has not changed.

The disposable Docker integration test runs an unprivileged shell that exits
after starting a six-second child. It checks that ExecIDs is empty and the child
is visible, attempts a stop, then checks that the container remains running.
The stop must succeed after background work ends within the test deadline.

## Private HTTP wake and drain

The experimental backend reader accepts GET, HEAD and opt-in form POST for an already parsed
school hostname and origin-form path. It limits work to 32 simultaneous reads
per instance, including requests waiting for admission. The PostgreSQL
resolver accepts a single project slug under the configured base domain.
It requires an eligible owner, a running Docker PHP project, enabled runtime
intent and a full container ID. Stopped, banned, disabled, missing and
unsupported targets are unavailable.

The reader captures the initial binding, acquires an HTTP activity over the
private Unix socket, then checks the binding again after wake and immediately
before dispatch. It compares project, owner, container, host, epoch and revision.
This is a sequence of checks, not a transaction spanning Docker and SQL.
The trusted connector must supply a fresh socket to that exact container and
observe the five-second dial signal. Caller-provided upstream addresses are
unsupported. The reader sends a single request. Only the signed project session and
validated form data described below can cross the boundary. Authorization
and raw browser cookies are discarded. Redirects are never followed.

Response reads use a 30-second deadline and a 16 KiB header limit. A slow sink
applies backpressure. When the client disconnects, the reader drains the
remaining upstream response without sending more data to the client. A lease
is released only before dispatch or after a complete response. An interrupted
upstream or uncertain completion requires independent reconciliation. The
finished response alone does not establish that all PHP background tasks ended.

### Hosted exercise

In rust-docker-adoption the Node fixture resolves the school hostname over
a private PostgreSQL socket and uses the Rust activity API to wake the
initially stopped PHP project. The test role has a single connection, a
three-second statement timeout and column-specific SELECT grants. The
fixture checks that it has no table UPDATE privilege on projects or intents.
This tests SQL grants inside a disposable runner. It does not isolate a
compromised backend from the host or other Unix socket credentials. The manager
checks the pinned container and bridge network before and after the TCP
dial. The backend receives a private Unix stream without the Docker address.
Only the Rust bridge retries refused connections before any HTTP bytes. The test checks the actual
PHP response. After manual stop, the live SQL lookup must deny access
before lease acquisition. A second attempt deliberately reuses the captured
binding and must be refused by the manager before another connection opens.
Look for http_woke_php=true, sql_http_after_stop_denied=true and
stale_http_after_stop_denied=true.
The restoreAdmission PostgreSQL job tests the live SQL resolver separately.
The loopback tests run with the backend dependencies installed via

```sh
cd apps/backend
node --import tsx --test test/managedHttp.test.ts
```

The Caddy production routes and server entry point are unchanged. This reader
has no public listener. Production still requires isolation of the gateway process,
a complete request and response header policy, persistent sessions,
custom domains, production upload storage, overload handling and end-to-end testing.
No migration or production activation is needed to roll back the lab.

### Anonymous gateway in the disposable PHP exercise

The lab now opens a temporary Unix socket inside its private directory.
The gateway streams GET and HEAD, including empty responses. It
copies Content-Type, forces no-store and nosniff, and rejects external redirects,
unsupported cookies, encoded and partial replies. It never forwards panel credentials.
Admission allows 32 simultaneous reads including SQL resolution. After the
first lookup each owner can hold eight slots across all projects. This bound
does not protect the initial SQL lookup against a flood. Saturation returns
503 with Retry-After of five seconds. The adapter needs a trusted listener,
request throttling and isolated per-site session support before public use.

Run node --import tsx --test test/managedHttp.test.ts test/managedGateway.test.ts
in apps/backend. The Docker job also verifies the PHP body and no-store
header through the socket before running the existing manual-stop checks.

### Short burst queue, local experiment on 2026-12-14

Run in apps/backend on Linux with CPUs 0-3 available:

    taskset -c 0-3 node --max-old-space-size=256 --import tsx test/gateway-wave.mjs

The gateway allows 32 active reads and up to 68 FIFO waiters (four per
host) for one second before SQL, then returns 503 with Retry-After. The
queue holds no runtime activities. Each wave issues 300 requests against
300 synthetic hostnames. An in-process HTTP responder delays 10 ms and
echoes the hostname. Client, gateway and responder share one Node 26.12.1
process on an i5-12450H. CPU affinity covers four logical CPUs. The V8
old-space cap does not limit RSS. No 13 GiB cgroup, disk workload, real
SQL, Docker or PHP is involved.

| Clients | 503 before (cddd172) | 503 queued | Queued p95 ms, all requests |
|---:|---:|---:|---:|
| 10 | 0 | 0 | 72.7 |
| 30 | 0 | 0 | 90.4 |
| 50 | 235 | 0 | 82.4 |
| 100 | 237 | 0 | 169.3 |
| 300 | 102 | 74 | 243.9 |
| 30 after burst | 0 | 0 | 66.4 |

One comparison, timing sensitive. Another queued run had 66 refusals at
300. All other replies matched their target. Active leases returned to
zero. A fast refusal lets a worker send another request earlier, so the
number of errors need not grow monotonically across waves. These numbers
do not establish production capacity or resolve the static engine benchmark.

### Private listener lifecycle

The isolated PHP exercise starts openManagedGateway in the service's
canonical 0700 directory. The listener binds gateway.sock with mode 0600.
It never removes an existing endpoint at startup. Stop new connections and
await close() before shutting down SQL or the runtime client. A disconnected
browser may still have a response draining upstream. A failed drain still
requires lease reconciliation.

The listener caps connections at 128 and request headers at 16 KiB, allows
five seconds for headers and limits keep-alive to 100 requests per socket.
It rejects protocol upgrades and CONNECT. The integration checks 404 for
missing and manually stopped routes and 503 with Retry-After for deliberate
stale data refused by the manager. Neither refusal may reconnect to PHP.

Local checks from apps/backend:

    node --import tsx --test test/managedGateway*.test.ts test/managedHttp.test.ts

In the hosted exercise Caddy receives a read-only mount of the dedicated
gateway directory at /run/zh-gateway. Its UID matches the gateway owner.
The control, terminal, Docker and raw HTTP bridge sockets stay outside
the mount. The Caddy container runs without a network or published ports.
The generated school route uses a fixed Host, removes authorization headers,
caps upstream connections at 64 and sets a four-second keep-alive. The
private listener closes idle connections after five seconds. Gateway
connection errors receive a non-cacheable 503 with Retry-After 5. The
production route generator still uses the established direct deployment
until an exclusive handoff is available.

### Project sessions and opt-in school forms

The private reader translates one PHPSESSID into a Secure, HttpOnly,
host-only __Host-zh-php browser cookie with SameSite=Lax or Strict. Its
HMAC binds the session ID to hostname, owner, project, epoch and container.
Invalid or duplicate browser tokens start anonymously. The gateway rejects
other Set-Cookie names, Domain, non-root paths, persistent lifetimes and
multiple cookies. The in-memory key rotates on reader restart. PHP session
files live in temporary storage and can disappear on sleep. Persistent login,
custom cookie policies and production upload storage still need work.

The Unix listener defaults to GET and HEAD. Passing true as the third
argument enables POST for application/x-www-form-urlencoded only. Require
the exact HTTPS Origin and a known length up to 64 KiB. Buffer one form
per admitted slot before contacting the manager, with a five-second upload
deadline. No chunked or compressed forms. Application authors must still
implement CSRF protection and keep GET free of state-changing actions.

The Docker exercise checks a fresh PHP session, a second GET with the signed
cookie and a third visit posting a field within that session. Run locally
from apps/backend with node --import tsx --test test/managed*.test.ts for
the non-Docker tests. Public routing remains unchanged.

### Local redirects and logout

GET and HEAD allow 301, 302, 303, 307 and 308 to the exact HTTPS project
origin. The gateway resolves a single Location against the requested URL.
It emits an absolute URL and never follows it. After POST it accepts only
302 and 303, both returned as 303 to avoid resubmission. Other destinations
or statuses in the redirect range fail closed before any cookies are sent.

PHP applications should destroy session state, expire the PHPSESSID cookie
on / with Max-Age=0 and enable strict session mode. The gateway translates
the standard PHP deletion into expiration of the dedicated host cookie.
Expiring a cookie alone cannot invalidate server state. The disposable test
checks a form redirect, a separate GET, logout and a replay of the old
cookie. Its strict-mode PHP application must issue a new session at visit one.

### Multipart in the private PHP lab

The fourth argument of openManagedGateway enables multipart separately
when form POST is enabled. Both switches default to false. Only a known
Content-Length and an unquoted, restricted boundary are accepted. The
20 MiB limit includes the entire multipart envelope. Two requests per
listener may hold temporary files. Each gets ten seconds for ingress.

The reader pins the authorized route before collecting either form type,
checks it again before wake, and repeats the existing checks before dispatch.
The broker does not allocate a PHP lease during ingress. The listener checks
for 128 MiB plus two maximum bodies of available space, then creates a 0600
file in the private socket directory and unlinks it before the first write.
The file is streamed once to PHP and closed on success or error. If this
directory is tmpfs, budget up to 40 MiB of temporary pages per listener.
The availability check does not reserve space against other services.

The disposable PHP fixture checks the session, is_uploaded_file and exact
file contents. Locally run the managedGateway and managedHttp tests for
upload capacity, byte preservation and ownership changes during collection.

### Lease-bound HTTP bridge

The Docker exercise runs a single Rust listener on http.sock, mode 0600,
inside the private manager directory. It checks peer UID and accepts a fixed
112-byte header containing the project, owner and activity UUIDs in binary
order followed by the lowercase 64-byte container ID. The ID is a comparison
against the verified inventory. The client cannot specify an IP or port.

The activity book atomically claims an active HTTP lease once. Rust checks
current authorization, the running container, the single pinned network and
private IPv4 address, connects to port 8080, then checks the binding again.
Only after acknowledgement can Node dispatch the request. Limits are 32
concurrent connections, five seconds to dial and 40 seconds to relay. The
backend still owns explicit completion after a complete response. A closed
stream alone never releases a lease. An uncertain transfer needs reconciliation.

The bridge trusts the backend to send one request, maintain HTTP policy and
complete leases honestly. It forwards bytes and does not parse HTTP. Keep
the socket away from Caddy and user containers. The lab expects eleven relays including the
composed gateway wake, Caddy request, POST, multipart and manual drain. It does not activate a production listener.

### Client pool comparison, 2026-12-15

Run `bash tests/gateway-transport-wave.sh` from the repository with backend
dependencies installed, Linux CPUs 0–3 and a systemd user manager. The script
runs 3 passes of 6 configurations with 10, 30, 50, 100, 300 and 30 clients.
Each wave visits 300 names. All 32,400 request times include client queueing
and failures. The 300-client rows below sum counts over three runs and give
the median of each per-run percentile and successful requests per second.

| Client transport | OK | 503 | p50 ms | p95 ms | p99 ms | OK/s |
|---|---:|---:|---:|---:|---:|---:|
| TCP default | 719 | 181 | 298.7 | 410.5 | 424.4 | 524.8 |
| TCP 32 | 900 | 0 | 256.1 | 405.8 | 421.5 | 678.2 |
| Unix 32 | 900 | 0 | 303.0 | 477.2 | 477.5 | 595.4 |
| Unix 64 | 900 | 0 | 261.6 | 405.4 | 418.5 | 680.6 |
| Unix 96 | 900 | 0 | 315.5 | 447.7 | 456.1 | 612.9 |
| Unix 64, fresh connections | 900 | 0 | 176.2 | 293.5 | 296.7 | 968.3 |

The default TCP wave exceeded the admission queue. Limiting in-flight
connections at the client shifted waiting to the client and avoided 503
on both transports. No other errors occurred. The gateway retained the
32-read limit and all activity counters returned to zero. No production
queue setting was changed. The single local Node process included both
client and gateway, a synthetic resolver, leases and a 10 ms echo server.
This was an i5-12450H with CPUQuota=400%, AllowedCPUs=0-3, MemoryMax=1G
and no swap. Wall time was 75 s, CPU time 92.1 s and highest sampled
process RSS under 124 MiB. No real PHP, PostgreSQL, HDD or Caddy was
involved. Results cannot establish school hosting capacity.
