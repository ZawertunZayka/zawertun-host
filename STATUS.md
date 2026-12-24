## 2026-12-24 — Managed PHP gateway and wake coordination

The experimental gateway now returns a Polish 503 with Retry-After after
12 seconds before dispatch. Late leases still settle. Concurrent wakes
wait for a fresh Docker identity check. An explicit local refusal after
a successful wake can be acknowledged without abandoning an activity slot.
Uncertain Docker outcomes still require reconciliation.

The disposable Docker job now requires a real idle stop followed by two
parallel GETs through the same gateway. [Reproduction and scope](docs/RUST_CORE.md).
The Node broker remains the production writer. No production deployment
or 300-site capacity result is implied.

- Local checks passed for TypeScript, 270 backend tests, Rust formatting,
  Clippy, 339 workspace tests, the separate Unix adapter and ledger microbenchmark.
- [Transport comparison](docs/test-results/gateway-2026-12-24.md) includes
  overload failures. No measured speedup at pool size 64.
- [First Docker run](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51608173712/job/159513466606)
  confirmed sleep at 60 s, parallel wake, 13 HTTP exchanges and active shell
  protection. A subsequent stopped recovery audit refused an unstable
  inventory immediately after the fixture stopped PHP. The lab now checks
  the stopped PID, OOM flag, list view and two identical empty bridge snapshots
  before the audit. No automatic retries of failed audits.

## 2026-12-24 — Optional offline WordPress template

Disabled by default. [Setup and rollback](docs/WORDPRESS.md). A SHA-256
verified Polish ZIP is staged outside Git before the image build. Creation
uses the existing PHP slot, shared disk, MariaDB quota and runtime broker.
Local checks passed for TypeScript, 267 backend tests, 41 runtime tests,
four cache tests, frontend build and Chromium.

The [Docker test at 9a64fa1](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51601462978/job/159491011422)
passed on a disposable runner. It installed through the broker, refused a
second install, restarted PHP, logged in and saved a draft during a public
read. Anonymous draft access was denied. The [PostgreSQL race](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51601462978/job/159491011802)
and [disabled API](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51601462978/job/159491012094)
also passed. These are separate tests. The browser uses a fixture API.
No deployment or target HDD capacity claim.

## 2026-12-24 — Offline development

- Updated mysql2 to 3.27.0 for GHSA-f763-mv98-7rv9. Local backend typecheck,
  262 tests and npm production audit passed.
- Chromium and Firefox passed the standalone loopback test. The PostgreSQL
  fixture now checks racing logins, separate projects and password rotation
  between verification and grant issuance. It passed on local PostgreSQL 16.
- [Docker CI](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51595592346/job/159471377443)
  used the actual Node RuntimeBroker for two standalone stacks. Creation,
  restart, recreation and repeated cleanup passed. The first HTTP request
  after recreation received 502 before a bounded retry succeeded.
  The [partial recovery test](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51596157085/job/159473268393)
  also exposed a short 502 after recovery. Gateway health now probes PHP-FPM
  through both nginx layers. The broker test requires a successful first GET
  after each explicit start, recreation and recovery, without HTTP retries.
  Production remains disabled. No server changes during this offline work.
- [WordPress 7.2 footprint](docs/CAPACITY_300.md) measured on a workstation.
  No capacity claim or change to project limits.

## 2026-12-20 — Net2FTP standalone login in the disposable stack

Chromium and Firefox passed the [loopback test](docs/NET2FTP.md) with the
original Net2FTP 1.4b client, Caddy, Fastify, PostgreSQL, PHP CLI and AsyncSSH.
The test verified navigation, directory creation, file bytes on disk, a Polish
editor round trip, rename, confirmed deletion and logout. It caught an upstream SFTP upload bug that
stored a temporary filename. The build now specifies SOURCE_LOCAL_FILE.
The Docker lifecycle was simulated in this test. The separate
[Docker component test](https://github.com/ZawertunZayka/zawertun-host/actions/runs/50670505638/job/156353236037)
passed with two nginx/PHP-FPM/OpenSSH stacks after moving upstream selection
before nginx rewrite break. It checked independent listings, wrong-project
routing, binary uploads and no published ports. CI also includes the browser
scenario against a disposable gateway. Full broker lifecycle, concurrent
sessions, failure recovery and resource pressure still need a separate VM.
Production remains disabled.

## 2026-12-19 — Ubuntu guest with both databases and PHP-FPM

Both KVM service profiles passed. The larger one rechecked 300 project
and owner pairs in each database and executed PHP after an interrupted
boot and after a maintenance barrier. The single-pool profile kept two
projects and rejected the third. One FPM container was exercised.
See [scope and measurements](docs/test-results/reboot-services-2026-12-19.md).
The full application, production migration and HDD load test remain open.

## 2026-12-19 — Reader process budget

A repeated KVM run exposed an OCI exec failure in the test reader at eight
tasks. A focused reproduction recorded 20 PID denials and zero OOM kills.
The reader now uses the school template's 64-task cap. Both suites passed
with a peak of nine tasks, 60 successful Docker reads and no PID denials.
The 300-pool broker took 8.11 s after a forced guest interruption and 8.10 s
after the maintenance barrier. No changes were made to production services.

## 2026-12-19 — Interrupted guest boot

The 300-pool KVM test now interrupts an additional guest boot before
Docker starts. One automated run missed the final success marker.
Its cause is unresolved. After separating the test console from system
output, a full rerun passed, including all 300 files after the interruption.
See [results and scope](docs/test-results/reboot-vm-2026-12-19.md).

## 2026-12-19 — Ubuntu reboot with 300 shared pools

A disposable 2-vCPU, 2-GiB Ubuntu 26.04.1 guest restored 300 ext4
account pools before Docker in 8.04 s and 8.06 s of broker startup.
An intervening boot with a synthetic migration barrier kept Docker down.
All 300 distinct files survived, with zero OOM kills on the successful
boots. The qcow2 disk used tmpfs. This covers storage and a Docker reader.
The production quota switch and the full-stack HDD trial are still open.
See [measurements](docs/test-results/reboot-vm-2026-12-19.md).

## 2026-12-19 — Cancel and retry on the same pair of sites

The hosted handoff test now publishes a smaller image, checks the
unchanged SQL source and cancels before SQL apply. It checks the original
1200 MiB pool, 120 GiB platform budget and both project bindings before
resuming PHP/SFTP. A new batch then attempts the 512 MiB cutover on the
same sites. Each pass requires PHP output, the static file, SFTP download,
a pinned host key and refusal of the previous user key. Run in the
disposable GitHub-hosted Docker job only. Local quota suite passed 136 tests.

## 2026-12-19 — Match resumed runtimes to the restored filesystem

Runtime capture now records the PostgreSQL filesystem UID, including the
legacy default of 1000. Apply, rollback and pre-SQL cancellation check the
approved project, owner and UID against the verified pool before resume.
A second approval read catches changes during mount verification.
Use one kit version throughout a maintenance operation. Earlier runtime
capture files lack the UID and are intentionally rejected by this version.
Local Python results were 287 passed and one skipped (restic unavailable).

## 2026-12-19 — Joined storage and runtime rehearsal

The hosted test now starts with an actual 1200 MiB ext4 account holding
one static site and one PHP project. It uses the maintenance SQL CLI and
storage broker in place of the previous simulated approval. It checks
that wrong routes prevent any start, then checks PHP and SFTP after
remount. This is a disposable Ubuntu runner, with the Docker daemon
running but all containers stopped during filesystem publication.
It does not cover a reboot, MariaDB or a production installation.

## 2026-12-19 — Mixed workload observations

Provisioning, wave and soak reports include per-device Linux disk deltas.
The load fixture checks initial container lifetimes between waves and at
soak completion. All 18 workload unit tests passed. A read-only local
sample parsed eight diskstats rows. This did not run the VM workload.

## 2026-12-19 — Runtime handoff component test

The hosted native SFTP fixture now includes PHP-FPM, project approval
in PostgreSQL and a real broker drain and resume. It checks disabled,
banned, expired-ban, changed-memory and stopped-project cases. Only the
storage approval call is simulated in this fixture. The ext4 test covers
that check separately. MariaDB, a machine reboot and a complete production
cutover are outside this component test.

## 2026-12-19 — Pre-SQL recovery

Selective runtime recovery now accepts a closed cancellation after verifying
the original allocation, policy, mounted project bindings and live broker
routes. The private kit built and passed its checksum check. Local Python
results were 283 passed and one skipped. The Docker and SQL boundaries of
the selective restart are simulated locally. The kernel fixture now also
checks broker routing after a cancelled publication and cold remount.
No production quota, service or backup changes were made.

## 2026-12-16 — Classroom routing and maintenance recovery

The private Ubuntu kit includes a bounded progress notifier, a broker
release candidate and project runtime inventory. Live read-only preview
matched one PHP runtime. The live services and quotas did not change.
The new kit passed the private PostgreSQL rehearsal and two exchanges
in each direction on an isolated copy. Capture, drain and resume used
simulated Docker and SQL boundaries locally. No production drain was run.

Local tests passed for 258 backend cases, 40 runtime cases, 279 Python
cases (one additional skip for unavailable restic), Ubuntu install and
rollback checks and isolated nft-backed IPv4/IPv6 rules. A synthetic
100-network daemon fixture behind the real broker needed 102 reads and
zero reconnects on a healthy reload. Full-stack 300-site acceptance,
a real cold HDD boot and maintenance recovery remain unverified.

## 2026-12-16 — Atomic broker deployment rehearsal

A private release with a replacement scripts directory is staged on Ubuntu.
Two installs and two reversions on an isolated copy preserved the original
directory inode. The new broker loaded 2 projects, 512 MiB and 160 GiB.
The live directory fingerprint stayed unchanged and services stayed online.
Local Python results were 269 passed and one skipped (restic unavailable).
The live exchange needs the masked units and pinned quota baseline.

## 2026-12-16 — Mixed workload capacity check

The disposable account workload now checks VM CPU count, memory and
broker free space before seeding. The test records the backend image
and runner fingerprints. All 16 local workload tests passed, including
the one-byte shortfall below the cleanup budget. No production traffic
was generated by the workload and 300-site acceptance is still open.

## 2026-12-16 — Legacy API quota consistency

The installed API reads the project and account limits independently.
The migration planner now clamps the old project entry to the shared
limit in the target environment. A separate process loaded the installed
configuration module with the planned target (2, 512, 512) and rollback
(2, 1200, 1200) settings. The original baseline matched the running host.
The updated SQL kit passed a fresh isolated PostgreSQL rehearsal.
Local Python results were 263 passed and one skipped. Production still
uses the original 1200 MiB shared pool. No service restart was performed.

## 2026-12-16 — Ubuntu local unit recovery

The persistent Docker fence also needs to cover a static broker unit
installed directly in /etc/systemd/system. A reversible exchange now
preserves the original inode and checks the approved digest. The local
suite ran 262 tests with one skip. On Ubuntu 26.04, systemctl --root
recognized the original, masked and restored states on a temporary
copy of the installed unit. Live units stayed active. The real systemd
reload and offline quota cutover still require scheduled downtime.

## 2026-12-16 — Ubuntu quota maintenance rehearsal

The pinned PostgreSQL 17.12 Alpine binaries and bundled Node 22 client
ran twice on Ubuntu 26.04 using independent synthetic databases under /run.
Both trials verified 1200 → 512 MiB SQL updates for two projects, replay,
rollback, four clean database shutdowns and unchanged binary hashes.
The production guard refused online operation before opening the volume.
The host remains online with its original pool and active budget. The
offline adapter still needs a controlled maintenance window for cutover.
No full-stack capacity claim follows from the SQL or scheduler tests.

## 2026-12-16 — Pre-commit cancellation and PHP admission

The production API limits school accounts to two sites. The live pool is
still 1200 MiB and the active platform budget is 120 GiB. Switching to
512 MiB and 160 GiB requires offline migration and a broker supporting
quota-status. Existing sites were left online.

Local tests passed for a real PostgreSQL source check, apply, rollback,
interrupted file operations with small stand-ins, the Rust scheduler and
the backend Unix socket integration. The mixed workload now accepts
explicit shared storage on a disposable VM. Its 300 sites have not been
load-tested here. The Rust manager remains experimental.

The first shared-pool test change failed the split PostgreSQL seed in CI.
99430b4 corrected the cohort check. Local PostgreSQL then admitted both
150-account batches and rejected account 301. The scheduler burst test
passed 50 process runs with 300 callers for 100 projects under bounded
CPU and memory. It deliberately tests rejection and retry, not HTTP throughput.
The server has a private, checksum-verified migration kit for 99430b4 and
a matching read-only preflight. There has been no live disk cutover.

## 2026-12-16 — Two sites per school account

The school installer selects two sites sharing one 512 MiB account pool.
The shared-mode backend clamps existing higher project limits at startup
and records each adjustment. Three concurrent requests for one owner on
PostgreSQL 17.12 yielded two reservations and one rejection. Occupied storage
was counted once at 512 MiB. A separate copy of the December 16 backup
passed a 1200 to 512 MiB ext4 trial, 63 entries and rollback. This does
not resize a mounted volume.

## 2026-12-16 — Restored tenant database inventory

On Ubuntu, the encrypted snapshot restored into a separate directory passed
the isolated PostgreSQL and MariaDB import and restart trial. PostgreSQL
matched both project records and reported one tenant database and zero
unvalidated constraints. The MariaDB inventory matched PostgreSQL. This
checks names, not all table contents, tenant grants or full system recovery.

## 2026-12-16 — School-scale PostgreSQL admission

The isolated PostgreSQL 17.12 test used the backend migrations, 300 synthetic
account/session rows and 300 concurrent project reservations. Admission
rejected account 301 and 48 of 50 competing attempts for the last two slots.
After a clean database restart, counts remained 300 users, 300 sessions,
200 static projects and 100 PHP projects. See docs/CAPACITY_300.md for
conditions. No claim about live websites or HDD throughput follows from this.

## 2026-12-16 — Same-disk restore and interrupted quota journals

An encrypted local restic 0.18.1 repository was initialized on the Ubuntu
server. The December 16 snapshot passed streaming read-back, restic check
with data, restoration into a private directory, full snapshot verification
and manifest comparison. Four isolated server-side tests passed. The existing
daily timer is enabled with the new backup scripts and protected settings.
The next automatic cycle has not yet been observed. The copy shares a
physical disk with production. No database or project was replaced.

245 local Python tests passed. An explicit recovery command accepts only
a complete matching journal rename for the next image operation. Truncated
staging files still block progress. Early cancellation before SQL commit is
not implemented. The hosted lab now interrupts both directions via SIGKILL.

## 2026-12-16 — Recovery and capacity evidence

[3b44bf8 passed all 20 jobs](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49794928619).
The earlier dependency failure was corrected. Ubuntu came back online after
boot and the missed daily backup. Backend semver 7.8.6 was deployed separately,
with the former image retained. Public health returned 200. Network wait timed
out on boot and the backup temporarily interrupted API access.

Mixed-pool publication now validates unchanged image hashes from the verified
export. Encrypted backup read-back must succeed before local rotation.
241 local Python tests passed, including a real restore with restic 0.20.0 in
a temporary repository. The archive contained test data only. 11 generator
tests passed. A paced soak and an unpaced stress run have distinct settings.
These changes do not migrate live pools or raise the 30-account pilot limit.
Still required: external repository, complete independent restore, offline
migration and full-stack 200 + 100 acceptance on a separate machine.

## 2026-12-16 — Recovered budget verification

The lab checks the actual ledger after startup, including zero pending
starts, zero stopped SFTP charges and exactly 128 MiB / 250 millicores
for the surviving PHP container. Local fmt and clippy passed, 330 Rust
tests passed, three opt-in tests excluded. The Unix integration and the
ledger benchmark passed separately. Docker recovery runs on hosted CI.
Backend typecheck and 254 tests passed with semver 7.8.6, production
npm audit returned zero findings. No change to production capacity.

## 2026-12-16 — Recovery of enabled PHP after manager death

The hosted lab now tests a separate crash before any manual stop. The
read-only recovery path accounts for the surviving PHP container, checks
the stopped SFTP companion and repeats Docker and SQL validation before
exiting with the recovery fence intact. Local workspace tests passed
328 cases, with two integrations left to their dedicated runners.
Formatting and workspace clippy passed. This does not activate the writer,
restore consumer leases or demonstrate full-host reboot recovery.

## 2026-12-15 — Scheduler lifecycle

Two regressions were reproduced before the change. A synchronous panic
constructing a classified start lost its worker, and completed starts kept
deadline tasks alive. The scheduler now isolates operation construction,
uses a common monotonic clock and stops waiting when the job reports a
result. All 20 scheduler tests passed locally, including 300 sequential
completions with a frozen clock and retry after panic. This is a queue
test, not a 300-site trial. The production writer remains unchanged.

## 2026-12-15 — Ubuntu release and migration baseline

[cbc1267](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49638356938)
passed 20 jobs. The installed backend matched the source and image, returned
200 for health and a public static HEAD, and had no restarts after activation.
The Python broker patch is on disk only. Docker requires this service.
The account migration preflight confirmed 1200 → 512 MiB and 120 → 160 GiB
with five projects per account. A root-only baseline was captured and
checked. No pools or limits were changed. The host has one disk and no
configured external restic repository. A fresh independent restore point
and offline cutover remain necessary.

Local Python discovery passed 237 tests including empty, truncated and
CRC-invalid SQL dumps with matching SHA-256. A restricted Ubuntu worker
verified the previous daily archive and separately read both newer SQL
streams. The daily snapshot predates project changes. Neither operation
certifies a current independent backup or a full machine restore.

## 2026-12-15 — Static admission and PHP completion

Run 49636062649 exposed a race between multipart response completion
and closing the upload descriptor. The fix waits for cleanup and has
a slow-close regression test. The backend passed 253 local tests, the
static Rust crate passed 36 tests, fmt and clippy. The static route
now queues before checking account state, narrows the SQL projection
and returns 503 with Retry-After on overload. Queue rotation, expiry
and permit recovery have dedicated tests. See [measurements and failed
bursts](docs/test-results/static-matrix-2026-12-15.md).

## 2026-12-15 — Static read safeguards

The Python reader now refuses multiply linked input on the opened
descriptor and bounds public streaming to the advertised length. Both
the current tree and a backport to 4691db3 passed 25 storage tests.
The benchmark now requires a 404 for the same-filesystem hardlink case.
See [three repetitions per configuration](docs/test-results/static-matrix-2026-12-15.md).
The Rust admission counters attributed every observed 503 to queue
capacity. No full-stack acceptance or production reader switch is implied.

## 2026-12-15 — Backend rollout and recovery evidence

[CI for d9815c6](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49632859654)
passed all 20 jobs. The Ubuntu backend alone was replaced after checking
three backup digests and restoring fresh PostgreSQL and MariaDB dumps into
isolated containers. Both scratch databases survived restart. This checks
database recovery only. Tenant credentials, files and a complete host
restore still need rehearsal. The previous image and source are retained.
All 88 deployed backend source files matched the new image. The public
home page and health endpoint returned 200. The experimental PHP gateway
remains off. The account limit remains 1200 MiB until offline cutover.
The 300-site mixed workload has not passed acceptance.

## 2026-12-15 — Caddy and private socket lifecycle

The isolated Caddy probe checks 503, Retry-After and no-store without a
gateway. The first hosted attempt stopped during the successful request.
A separate reproduction returned HTTP 499 when nc closed the request side.
An HTTP client retrieved the complete fixture body on Ubuntu. The lab now
uses wget for successful responses. Runtime sockets are pinned by inode
and checked before cleanup. Local tests passed 249 backend tests, 233
runtime tests and the separately run Node/Unix integration. The production
edge and quotas remain unchanged.

## 2026-12-15 — Database restore checks

[CI at 0858713](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49415096702)
passed 20 jobs, including the interrupted update and journal capture.
On Ubuntu the latest daily backup passed 13 checksum checks. Restoring
PostgreSQL and restarting the scratch cluster yielded one account,
three projects, zero tenant databases and zero unvalidated constraints.
A separate disposable MariaDB 11.4 trial restored two synthetic schemas
and verified text, binary values, a trigger and a stored function after
restart. No tenant grants or real MariaDB data were tested. The active
storage policy has not been changed.

## 2026-12-15 — Interrupted quota activation

Rollback after replacing only the first configuration file now records
an explicit interruption. Image rollback and retention require either
that receipt or the completed apply receipt, plus matching restoration
and SQL verification. The new capture command saves the final journal
under the maintenance locks before closure. Local discovery passed 233
tests. The disposable CI lab now exercises both forward recovery and
direct reversal after process exit. See [operator steps](docs/SHARED_ACCOUNT_STORAGE.md).
Production limits and service binaries have not changed.

## 2026-12-14 — ext4 metadata and replay checks

On Ubuntu the detached worker at 8ab9774 verified 65 entries from the
daily archive, including mtime, resized the scratch pool from 1200 to
512 MiB and checked rollback. The site returned HTTP 200 afterwards.
Preparation now checks the inventory version even on replay. Local
discovery passed 230 tests including a real two-batch ext4 fixture.
Legacy batches require their original recovery tools. See
[offline preparation](docs/SHARED_ACCOUNT_STORAGE.md). Production is
still on the previous quota. No 300-site capacity result is implied.

## 2026-12-14 — Detached batch preparation and SQL recovery trial

[CI on 927a752](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49408434599)
passed 20 jobs, including actual systemd worker preparation on a disposable
ext4 pool, journal replay, SQL, publication and reversal. Local discovery
passed 228 tests. Ubuntu ran 126 isolated quota tests and verified another
512 MiB candidate from a private 1200 MiB backup copy (65 entries).
The active Docker unit requires the storage broker. A separate PostgreSQL 17
trial using the installed image's binaries under systemd restored a daily
dump and restarted without a network or Docker database service, using
the same UID 70 as the server image. It found one user, three projects and
zero unvalidated constraints. The Alpine environment warned of unavailable
locales. This used a fresh no-locale cluster, not the live PostgreSQL volume.
Live migration still requires writer isolation, metadata checks, compatible
service binaries and a fresh offline copy. No customer data was replaced.

## 2026-12-14 — Verified rollback budget on Ubuntu

The running broker's effective 122880 MiB budget and original configuration
were saved and read back privately. A scratch copy of the server settings
passed source budget pinning, snapshot recovery, 512 MiB / five projects /
163840 MiB configuration and exact rollback to the pinned pair. The server
passed 123 quota tests and local discovery passed 225 tests. The live
configuration is unchanged. The production pin requires offline locks
before creating an image journal. No public traffic was stopped.

## 2026-12-14 — Server-side candidate preparation

On Ubuntu 26.04, the isolated e37c3e9 worker prepared a 512 MiB candidate
from a 1200 MiB single-pool daily backup. All 13 manifest entries verified.
The trial compared 65 filesystem entries and verified original-image rollback.
Candidate read-back and a separate read-only ext4 check on a private copy
passed. The server ran 119 quota tests in a restricted transient unit.
Subsequent local discovery passed 222 tests including the staging budget
guard. The production broker still enforces 1200 MiB per account and
122880 MiB globally. No live cutover or full platform recovery is claimed.

## 2026-12-14 — Sequential image batch publication and reversal

quota_images.py checks the full batch against its verified journal and
SQL input export before moving files. A retry completes the interrupted
owner first. Reversal requires a restored configuration, matching receipts
and PostgreSQL rollback verification. Both directions retain the startup
fence and both image versions. Local Python tests passed 220 cases.
This command requires prepared images and a separate maintenance window.
No production images or quotas changed.

## 2026-12-14 — Offline configuration activation command

quota_activate.py checks the reviewed SQL plan and committed summary against
the original storage export and published pools. It checks both disk budgets
and persists the root inventory before replacing configuration. Both apply
and rollback leave startup fenced. SQL, image reversal and release remain
explicit operator phases. No production changes were made.

## 2026-12-14 — Storage journal to SQL input export

The root-only quota_inputs.py command builds the PostgreSQL CLI input from
a verified or published batch. It checks image and manifest identity, reuses
original transaction IDs and derives stable rollback IDs. Identical retries
resume staged publication without overwriting evidence. The SQL operator
still reviews the exported digest and supplies trusted absence records.
No live database, mounts or service settings were changed.

## 2026-12-14 — PostgreSQL quota maintenance command

The backend now prepares, applies, verifies and rolls back an operator-supplied
batch over a local PostgreSQL socket. Rollback compares the original summary
digest before COMMIT. The CLI requires reviewed inputs and external writer
isolation. It does not publish disk images, manage services or change live
quotas automatically. See docs/SHARED_ACCOUNT_STORAGE.md for the SQL phases.
Local TypeScript checking and 242 backend tests passed.

## 2026-12-14 — Running storage policy and routing verification

The verify-broker command checks the closed batch and mounts, then queries
the storage process over its private socket. A stale in-memory project map,
wrong pool set, quota mismatch or insufficient free space blocks verification.
The check requires a broker with quota-status support and isolated writers.
The hosted test exercises both directions and deliberately clears the test
broker's routes to verify refusal. Production settings remain unchanged.

## 2026-12-14 — Post-closure mount verification

After isolated broker startup, quota_close.py verify-boot compares the
restored manifests and actual loop and bind mounts against the selected
apply or rollback evidence. Run before admitting writers. This check is
read-only and independent of application or database health checks.

## 2026-12-14 — Resumable offline quota closure

The root-only quota_close.py command checks a saved journal, validates evidence
and completes retention and closure in a single locked pass per commit.
Status recognizes a lost acknowledgement without moving files again.
The operator still isolates writers and supplies fresh SQL evidence. No
service startup or live quota change is part of this command.

## 2026-12-14 — Offline quota finalization

The SQL verifier now requires previously committed operations and checks the
original all-owner summary in either direction. The finalizer rechecks the
retained and active data under the publication locks, refuses conflicting
completion records and archives the pending journal with one no-replace
rename. The trusted operator must keep writers stopped from verification
through finalization. See [the offline sequence](docs/SHARED_ACCOUNT_STORAGE.md).
Local tests passed 204 Python and 242 backend cases plus TypeScript checking.
The hosted fixture exercises interrupted closure and storage assembly in both
directions. This does not cover a physical reboot, production service startup,
or full application restore. No production cutover has been performed.

## 2026-12-14 — Quota image retention under maintenance lock

The offline retention helper separates rollback files from active mount
directories using same-filesystem, no-replace renames. It checks hashes,
batch ownership, configuration receipts and exact file sets before a move.
Both directions support retries. The rollback path also retains the unused
smaller images after a fully applied and reversed transaction. Local Python
discovery passed 199 tests. The broker fence remains mandatory. No production
images were moved. See [the offline sequence](docs/SHARED_ACCOUNT_STORAGE.md).

## 2026-12-14 — Broker recovery and legacy budget

[CI on 8ee2df0](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49377491166)
passed 20 jobs. On separate ext4 copies at both 512 and 1200 MiB, a new
process recovered after abrupt exit following the first project bind.
Cold remount and content checks passed. This did not reboot a host or
remove the live migration marker. Startup now validates the account inventory
before mounting pools and reuses the verified routing map.

The read-only candidate check recognized all three existing project binds.
The running broker reports 122880 MiB globally and 1200 MiB per pool.
The source configuration lacks an explicit global budget. Capture an
explicit rollback baseline before switching implementations. The new
preflight detected this condition. No live settings changed. Python
discovery passed 194 tests. See [the procedure](docs/SHARED_ACCOUNT_STORAGE.md).

## 2026-12-14 — Offline quota inventory

New batches can read the complete active manifest set under publication
locks and compare it with committed PostgreSQL summaries. The collector
rejects extra files, changed bindings and missing absence evidence.
Activation still checks the images separately. The lab now reconstructs
the inventory on every retry after a forced process exit. Local Python
discovery passed 184 tests. The migration fence stays in place. No live
quota changes or service restarts.

## 2026-12-14 — Compare recovered projects against backup inventory

The isolated PostgreSQL 17 restore verified all three project records after
restart, including owner UUIDs in shared storage mode. Full snapshot verification
passed first. The same check now gates empty-target restore before MariaDB.
Local Python discovery passed 178 tests. The live installation was not replaced.
A complete [disposable migration](docs/MIGRATION.md) remains pending.

## 2026-12-14 — Manual PHP stop and account quota rehearsal

[CI on e789817](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49366234856)
passed with a real PHP response and two terminals active during stop.
Local Python discovery passed 177 tests. An isolated, unmounted copy of
one daily backup passed a 1200 to 512 MiB trial with 65 entries verified.
e2fsck created an empty lost+found on the copy. The archive digest matched
afterwards. After a temporary image swap, the restored 1200 MiB image
matched the original SHA-256 and passed read-only e2fsck. Live quotas and routing are unchanged. Full service restore, configuration rollback and
full-stack load acceptance remain open. See [trial limits](docs/SHARED_ACCOUNT_STORAGE.md).

## 2026-12-14 — HTTP transport through the Rust manager

The disposable PHP path now uses a private Unix stream bound to one HTTP
lease. No IP file or direct backend TCP dial is required. Local backend
tests passed 242/242. Runtime inspector tests passed 231 with two explicit
integration cases skipped by the default command. The first debug link ran
out of local disk space. Rebuilding in a fresh temporary target with test
debug info and incremental compilation disabled succeeded. Production
routing is unchanged. See [the bridge](docs/RUNTIME_EXECUTABLE.md#lease-bound-http-bridge).

## 2026-12-14 — PHP redirects and logout in the private lab

Local backend tests passed 239/239. The gateway now translates a same-origin
302 after a form into 303 and accepts PHP session expiration. The Docker job
requires a separate GET and a new session after logout. No public routing
or production cookie settings changed. See [the contract](docs/RUNTIME_EXECUTABLE.md#local-redirects-and-logout).

## 2026-12-14 — Private gateway shutdown and manual stop

The private Unix listener waits for outstanding work after a downstream
disconnect. Local backend tests passed 234/234. The Docker exercise now
checks manual-stop and stale-route responses through HTTP as well as the
existing direct reader tests. No production listener is enabled.
See [listener lifecycle](docs/RUNTIME_EXECUTABLE.md#private-listener-lifecycle).

## 2026-12-14 — Private PHP gateway and quota recovery

231 backend suite tests passed locally, including owner admission, streaming,
HEAD, filtering, and overload. The disposable Docker job exercises the gateway
on a Unix socket. Production still uses its existing Caddy routes.
74 quota tests passed. Activation and recovery now reject unexpected hidden
pool files. Production quotas have not been reduced.

## 2026-12-14 — PostgreSQL-backed cold HTTP read

The [integrated Docker exercise](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49330261852/job/151797162095)
passed its PHP step with a column-restricted SQL reader. It checks a missing
hostname before wake, the real PHP response, and two independent refusals
after manual stop. The stale binding is now only a negative test.
No production route has changed.

## 2026-12-14 — First HTTP wake in the disposable PHP lab

The [Docker exercise](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49309742442)
passed its PHP step with a real GET waking the stopped container. The
[PostgreSQL resolver test](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49309970155/job/151724559105)
passed separately. Node uses a fixed binding in the Docker exercise to test
refusal even with stale route data. Local backend tests passed 227/227,
including eight reader tests. The production Caddy path remains unchanged.
[Reproduction and limits](docs/RUNTIME_EXECUTABLE.md#private-http-wake-and-drain).

## 2026-12-14 — Detect background work before PHP shutdown

The [initial Docker run](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49306451705)
confirmed the detached child blocked shutdown and the stop succeeded after
it exited. A later immediate stop after a fresh start returned ActiveLeases.
[The updated test](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49307061244)
waits up to ten seconds for both nginx processes and PHP-FPM before the
restart snapshot and still requires the first composed stop to succeed.

Local tests of the runtime manager and store reported 236 passed and two
ignored. PostgreSQL cases require the separate CI job. Formatting and
Clippy passed. The [process guard](docs/RUNTIME_EXECUTABLE.md#background-processes-before-a-php-stop)
is limited to the approved PHP image. The process snapshot does not replace
activity tracking, recovery or a complete writer handoff.

## 2026-12-14 — Recovery under an existing writer fence

The [stopped-fleet restart](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49297749649)
passed in CI. The first [surviving-shell run](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49297952804)
failed because the admission audit correctly rejected a running PHP container
after a committed manual stop. The fix separates read-only diagnostics from
admission and checks network and resource drift before classifying a conflict.
The [corrected Docker scenario](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49298601764)
passed the PHP step. See [test procedure and limits](docs/RUNTIME_EXECUTABLE.md#fenced-restart-diagnostics).

The [subsequent change](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49298855296)
adds a pre-stop check for surviving exec sessions. Local Rust tests for both
runtime packages reported 233 passed and two ignored. PostgreSQL cases require
the separate CI database job. The stop veto and retry were tested locally
with an emulated Docker API. No production service or data changes.

## 2026-12-14 — Managed terminal drain in the disposable runtime

[All 20 CI jobs passed at a22acf3](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49295259218).
The [Docker job](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49295259218/job/151672816605)
used a real PHP container, PostgreSQL and two private WebSockets. The first
shell remained usable during manual stop. The second client disconnected
during a five-second foreground command. Rust confirmed both exits before
completing the drain. The lab reported writer_ready=false and host_attestation=false.

Local results were 219/219 backend tests and 55/55 runtime library tests.
Backend type checks, Rust formatting and runtime Clippy with warnings denied
passed. Reproduce the integration case on a disposable GitHub runner via
the rust-docker-adoption job in .github/workflows/ci.yml. Look for
manual_drain_preserved_shell=true, terminal_exit_before_release=true and
terminal_disconnect_recovered=true in the PHP step.

The [managed terminal](docs/RUNTIME_EXECUTABLE.md#managed-terminal-transport)
is injected only in the lab. Production still uses the legacy runtime.
Open gates include exclusive Docker ownership, HTTP and SFTP activity across
restarts, descendant and background work tracking, crash recovery, reboot
and the 200 static plus 100 PHP full-stack HDD test.

## Terminal session lifecycle

The terminal route delegates stream ownership to a session handler. It
rechecks authorization before shell startup and before exposing the stream,
disposes late streams and coalesces pending resize requests. Local backend
tests passed 211/211 including a loopback WebSocket with a test duplex stream.
[All 20 CI jobs](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49289761834)
passed at 053af70. The hosted terminal fixture used a private WebSocket to
reach a real PHP container. It verified UID 1000 and /var/www/html, then
confirmed normal shell exit through Docker exec inspection. This does not
prove process termination after an abrupt disconnect, descendant cleanup
or safe runtime lease release. The hosted storage test also confirmed both
configuration crash recoveries with PostgreSQL restart and replay.

## Private backend activity transport

48 Rust runtime tests passed locally including the Node-to-Axum Unix test.
Three backend fault tests covered dropped acknowledgements, mismatched
tokens, uncertain starts and unsafe sockets. The real public HTTP gateway,
SSH sessions and terminal have not switched to this adapter. A live handoff
requires proof of upstream completion and independent crash recovery.

## Mixed pools, runtime admission and sustained load tooling

Already-sized 512 MiB pools now remain read-only during a batch shrink and
rollback. PostgreSQL verified their original row versions, refused stale
snapshots and replayed lost acknowledgements in [CI](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49287757166).
Other changing pools still require one common source quota above 512 MiB.

The [combined ext4 and PostgreSQL test](docs/test-results/quota-config-recovery.md) passed after database restart.

Local checks passed for 73 Python quota tests, 47 Rust runtime library tests
and 6 load driver tests. The mixed profile exercises 200 static and 100 PHP
fixtures with a configurable active subset. The continuous traffic mode was
tested with a simulated clock. No full-stack soak or HDD result is claimed.
The runtime activity cap remains experimental until live consumers participate
in the single-writer handoff. No production service was changed.

## Offline configuration and SQL recovery

The batch journal now coordinates the two configuration files. Reversal of
published images is blocked until configuration restoration has completed if
activation began. The uniform-shrink PostgreSQL helper applies or reverses all
owner plans in one transaction. See docs/test-results/quota-config-recovery.md
for the separate hosted ext4 and PostgreSQL checks. The local quota suite passed
73 tests. All 20 [CI jobs](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49285733848) passed at 6a67fd6.
Production remains unchanged. Mixed source quotas, complete end-to-end
recovery after reboot and final maintenance release still need verification.

## Private configuration recovery

Offline quota migration can now stage and verify both original and planned
configuration files in a private directory. Unknown broker settings stop
planning before they can be dropped. Source policy parsing is shared across
all absence checks. The snapshot does not edit running configuration.
Local tests covered interruptions, stale inputs, integrity and file permissions.

## Batch quota journal

One protected pending file now holds up to 512 pool intents. Every owner must
finish copy verification before publication starts. Only one owner can be
publishing or rolling back at a time. Reverse recovery prevents further forward
transitions. The original single-owner format remains available and rejects
batch records. No operation here removes the maintenance marker.

38 local quota tests passed. The two-owner test interrupts publication of the
second image and rolls both owners back using small files with mocked authority.
The hosted fixture adds a child-process exit with 300 journal records. That
count measures metadata handling only. SQL and config activation, independent
inventory checks and final service recovery still require integration.

## 2026-12-14 — Apple-inspired workspace and dot-matrix headings

Implemented the user's visual references as a graphite workspace with rounded
panels, a separate desktop shortcut rail, sidebar profile, restrained shadows and
light/dark themes. Existing API-backed capacity, projects, tools, support, admin
navigation and account controls remain. Mobile uses the existing full drawer;
keyboard navigation, responsive fit and contrast checks pass in both themes.
Dot-matrix headings use bundled OFL Doto Latin/Latin-Extended WOFF2 (~9 KiB),
with optional locally installed NDot 55. Original proprietary Ndot is not shipped;
body text retains system fonts. No external font requests or new dependencies.
Only desktop sidebar has bounded blur, with reduced-transparency/forced-colors
support. Production build and TypeScript check passed; final Chromium run passed all
14 smoke scenarios, 4 request scenarios and both-theme design checks. Generated
Monaco ESM and local font copies verified. CI 49283148401 passed for the UI change.
Production server is powered off and was not modified.

## 2026-12-14 — quota planning accepted in CI

CI 49280621944 at 2c186c8 completed 20/20 successfully. The extended PostgreSQL
fixture passed after correcting its parameterization bug; no assertions were
weakened. Whole-owner config/cutover checks, root shrink/publication/rollback,
SFTP, browser, Rust and dependency audit jobs all passed. Operational migration,
protected config publication and full batch fence/finalizer remain gates.
Server remains untouched while powered off. User now requests an Apple-inspired
frontend redesign; continuing locally while preserving all existing functions.

## 2026-12-14 — PostgreSQL fixture correction (CI pending)

The extended unallocated-owner fixture reached its final audit collision case
but failed with SQLSTATE 42P01: a test string concatenation was accidentally
literal SQL rather than a parameter. Corrected parameterization; the wrong-prefix
collision refusal assertion is retained. This failure is not counted as a pass.
The preceding config-plan commit c9ddd1d completed CI 20/20 successfully.
TypeScript validation passes after the fixture fix; new real PG run required.

## 2026-12-14 — all-owner cutover consistency gate (CI pending)

Added a pure bounded validator comparing complete caller-supplied root and DB
owner inventories against a recomputed configuration plan. Exact user/project
sets, binding UIDs, generations, target quotas and approved reservations must
agree. Already-512 owners use explicit unchanged variants without fabricated
mutation IDs. Physical admission counts each allocated pool or unallocated owner
with approved reservations once, not every project/request. Mixed old pools,
stale quotas, mismatched absence evidence and over-budget reservations refuse.
Twenty config/cutover unit tests passed; backend regression suite 200/200 passed.
The result always states readiness=false and attestation_verified=false. Input
completeness/freshness and supplied plan hashes are not independently proven.
Current single-owner intent cannot orchestrate multi-owner global cutover; a
batch-wide fenced protocol and protected config publication remain required.
No production changes; server is temporarily powered off by the user.

## 2026-12-14 — unallocated owner reservation reconciliation (CI pending)

Added a separate version-2 offline PostgreSQL plan/API for owners with no root
pool and no projects. It requires exact bounded root absence evidence tied to
owner, transaction, source quota and source config SHA; this supplied evidence
is not independently attested by SQL. No synthetic empty manifest is created.
Existing version-1 allocated-owner plans stay compatible. Shared full-set CAS,
short locked transactions, distinct append-only audit markers and rollback
preserve terminal history. Active request project links or any new project
refuse migration. Local TypeScript and malformed-evidence unit test passed;
extended concurrent PostgreSQL fixture awaits CI. No production changes.

## 2026-12-14 — quota configuration planning and confirmed reconciliation

CI 48991922139 at eb940e7 completed 20/20 successfully, including the
PostgreSQL quota reconciliation fixture and real ext4 reverse crash/resume lab.
Rollback preserved both images, exact source manifest and the migration fence.
Added a pure bounded configuration planner for account 512 MiB / platform
163840 MiB. Non-target environment bytes and secrets remain unchanged; plan
repr/errors exclude raw configuration. Legacy omitted disk reserve remains
5120 MiB with explicit provenance flags; mismatched effective reserves fail.
Ten planner tests passed locally. No configuration application, fence removal,
service activation or production changes. Remaining: protected config publication,
unallocated-owner reservations, coherent maintenance orchestration and finalizer.

## 2026-12-12 — rollback and PostgreSQL reconciliation (CI pending)

Filesystem rollback now has durable rolling_back/rolled_back intent, inverse
no-overwrite renames, exact raw-manifest restoration and resume barriers. Both
images/fence remain. Root lab adds three reverse abrupt-exit boundaries and
read-only verification of restored source and retained candidate. Local34quota
unit tests passed. No service activation, config/DB mutation by rollback library.
Separate pure PostgreSQL library builds bounded narrow owner/project/request
CAS plans and updates only quota values. Apply/rollback use capacity advisory
lock and append-only transaction/hash audit markers for lost-ack replay. Auth
secrets and request prose are excluded. Dedicated disposable PG fixture added;
local TypeScript check passed, real PG results await CI. Actual orchestration
still must keep backend stopped, phase PG separately from all-Docker-off FS
operations, and coordinate uniform global config and unallocated reservations.
No production changes.

## 2026-12-12 — real fenced publication accepted

CI48990428728 atcbc18c1:19/19success. Real ext4 fixture confirms fresh-process
resume after old/candidate image renames and metadata replacement, idempotent
publication, retained source/raw manifest and read-only new+retained filesystem
verification. The final state remains fenced. Journal/shrink/oversized-content,
backup roundtrip and reader shutdown fixtures remain green. No production changes.
Local26quota tests include9publication cases and metadata-directory durability
before published intent. Remaining gates: actual rollback protocol, complete
versioned inventory, DB/config coherence, full operational quiescence/recovery
and a verified finalizer. No CLI, service activation or fence removal added.

## 2026-12-12 — fenced image publication (CI pending)

Added offline publication library owning backup→broker→writer locks. It checks
known consumers stopped, no loop mappings, private files, exact sizes/hashes and
ready owner/generation/bindings. Image renames cannot overwrite destinations;
old source image and raw manifest are retained. Resume classifies prepared,
old_retained, candidate_active and manifest_published, refusing ambiguity.
Observed files/directories are fsynced again on resume before journal advancement,
including the crash gap after metadata rename before directory fsync. Fence is
never cleared; no DB/config updates, rollback, service start or production CLI.
Local26quota tests pass (9publication). Hosted ext4 lab now kills child writers
after each image rename and metadata replacement, then resumes/verifies both
new and retained filesystems. Real CI result pending. No production changes.

## 2026-12-12 — durable intent accepted in real CI

CI48989261712 at81b8f4f:19/19success. Hosted real ext4 lab confirms abrupt
journal-writer exit retains the fence, verified intent reopens in a new process,
and partial replacement refuses inspection without deleting pending/temporary.
Copy shrink/readonly rollback/source SHA and oversized600MiB content preservation
pass. Existing backup roundtrip and reader shutdown checks remain green.
Backup capture race regression was reproduced before fix; capture now rechecks
fence under writer lock. No production changes. This proves intent durability
within process/crash fixture scope, not power-loss recovery or image publication.
Next gates: versioned full metadata inventory, actual image/config/DB publication,
interrupted-state recovery, trusted quiescence/global backup lock and finalizer.

## 2026-12-12 — durable quota intent and backup fence (CI pending)

Added root-only account-quota-copy-v1 journal using existing service/writer
locks and .account-migration.pending. Strict bounded duplicate-free JSON,
source+manifest+candidate hashes, transaction/generation CAS, monotonic phases,
exclusive create, file/directory fsync and atomic replacement. Interrupted
publication preserves pending+temporary and refuses inspection; abort retains
fence. No image operations, quiescence verifier, clear/finalizer or public CLI.
Backup now rechecks migration fence after acquiring writer lock; race reproduced
against previous code and regression passes with fix. Local11journal+1capture
+3geometry tests passed; real abrupt-process/reopen/partial-temp root test added.
Shrink failure also verifies600MiB payload digest and project metadata intact.
No production changes; full actual migration/rollback remains a separate gate.

## 2026-12-12 — real copy shrink accepted

CI48988424910 at20dd9b2:19/19success. Disposable real ext4 lab confirms1200→512MiB
copy shrink, two project UIDs, content/attributes/hardlinks, unchanged original
SHA256, read-only rollback and oversized refusal. Inode numbers are explicitly
not guaranteed. Existing shared ENOSPC/remount, legacy migration rollback,
backup roundtrip and lost-watch shutdown tests remain green. This is not a
production migrator or full-stack restore/300-site benchmark. No live images,
services, configuration, DNS or secrets changed. Next: durable publication
journal, interrupted-state recovery and operational migration/rollback acceptance.

## 2026-12-12 — copy-only ext4 shrink experiment (CI pending)

Added hosted-only disposable lab for original1200MiB → verified512MiB copy.
The original is retained, read-only/no-journal-replay mounted for rollback
verification and SHA256 checked unchanged. Two project UIDs, content, modes,
file/directory xattrs, symlink targets and hardlink relationships are checked
independently; old tree_sha alone does not cover xattrs/hardlink topology.
A separate600MiB payload must refuse shrink, without truncation. Geometry is
bounded/strictly parsed after resize and before clone-only truncation, even
under Python optimization. Three local parser tests passed. Real ext4 results
await CI; no production migrator, journal publication or server changes.

## 2026-12-12 — CI quota/default and watcher acceptance

CI48987822573 for1c9b7c7 completed19/19success. Real shared ext4 lab confirms
1GiB+10MiB unequal usage, kernel ENOSPC, separate-account writes and remount;
legacy migration rollback and shared backup roundtrip also pass. Reader lab
confirms automatic/SIGHUP reload, generation fences, SIGTERM and controlled
error/socket cleanup on watch loss. Backup marker explicitly retains
full_stack_restore=false and reader production_ready=false. Six assessment
unit tests pass locally, including subsequent competing/hardlinked lock checks.
No existing pool was shrunk and no production services/configuration changed.
Next storage gate is copy-only shrink experiment plus durable publication and
verified rollback, not metadata editing or live image truncation.

## 2026-12-12 — quota assessment and CI regression

Added a read-only offline assessment CLI for existing account pools: protected
existing locks, real mount/binding checks, pending-state fences, block/inode
usage and conservative backup/staging space. It never resizes or publishes and
always reports ready_for_migration=false. Six new unit tests pass; actual shrink
and rollback remain unimplemented/unaccepted. No production changes.
CI48987448132 and48987511210 ended18/19: legacy 1200-MiB fixture assumed the old
default. Fixed fixture with an explicit legacy limit, retaining ENOSPC/remount
assertions and restore under the new512default. Hosted reader lab also requires
controlled nonzero exit/socket cleanup after watch loss. New CI result pending.

## 2026-12-12 — agreed disk policy: 512 MiB / 160 GiB

Latest user decision sets new account pools to 512 MiB and the default global
active-storage ceiling to 163840 MiB (160 GiB). Three hundred new pools reserve
150 GiB. Keep 5-GiB minimum host reserve and actual disk allocation checks;
this is a storage budget, not proof of whole-platform 300-site throughput.
Explicit existing installation policies/images are not silently migrated.

## 2026-12-12 — account quota target 512 MiB

Per latest user decision, new backend/root/account-pool defaults agree on
512 MiB total per account, shared rather than split between projects. Existing
explicit configuration, project-count limits and real 1200-MiB images are
preserved. Regression verifies reading legacy metadata and refusing implicit
quota changes; 33 storage/policy and 10 migration tests passed. Existing pools
require verified offline migration before the new physical quota applies.
300 new pools need 150 GiB; unchanged 120-GiB platform budget admits 240.

## 2026-12-12 — static systemd shutdown

Experimental static executable now handles systemd SIGTERM through its owned
shutdown path. The mounted CI lab requires successful exit and socket removal;
local binary SIGTERM fixture and Clippy passed. Experimental configuration,
sandbox assumptions and manual/automatic reload rollback are documented in
infra/experimental/README.md. Full systemd/SELinux acceptance remains separate.

## 2026-12-12 — explicit physical storage budget

Root policy and broker share strict validation for PLATFORM_STORAGE_MB and
HOST_DISK_RESERVE_MB. Defaults remain 120 GiB and 5 GiB; real free-space and
preallocation checks are unchanged. Nine policy and 23 broker unit tests pass.
Code-backed capacity review identifies the 102-account default disk ceiling,
backup capacity and aggregate CPU constraints; no production limits raised.

## 2026-12-12 — automatic shared metadata notifications (experimental)

Root-pinned account metadata now supports opt-in inotify refresh with
`ZAWERTUN_STATIC_AUTO_RELOAD=1`. One owned loop coalesces events, retries bounded
worker contention, and stops serving if the watch is lost. Malformed manifests
cannot replace the verified index; fresh per-file fences remain mandatory.
Default manual SIGHUP mode and production backend gate remain unchanged.
Local static tests, fmt and strict Clippy checked; real mounted automatic
adoption is added to the existing hosted CI lab and awaits its result.
This does not establish 300-site capacity or activate the production reader.

## 2026-12-12 — trusted reload potwierdzony real CI

8c73ece i CI48985673919:19/19success. Realny ext4/bind lab potwierdził
SIGHUP adoption nowych projektów i generation bez zmianyPID; wrong-bind,
foreign account, whole pool i migration fences nadal passed. Local32tests,
fmt i Clippy passed. To eksperyment: publiczny frontend/backend pozostają
w poprzednio zweryfikowanej wersji, Python reader i backend gate zachowane.
Dalej wymagane automatyczne powiadomienia root storage, niezależny pool audit,
production Runtime Manager/gateway oraz pełne300site/restore tests.

## 2026-12-12 — trusted reload shared index (przed real CI)

Rust static reader ma atomowy refresh owner/generation index przez zaufany SIGHUP,
bez restartu i bez skanowania po publicznych cache misses. Błędne metadane nie
zastępują poprzedniego indeksu, a fresh-state/inode validation nadal obowiązuje.
Naprawiono readdir cursor współdzielony przez dupFD; regresja najpierw odtworzona.
Dodano globalny bound10000bindings i serializację reload. Local32tests, fmt,
Clippy all-targets oraz Pythoncompile passed. Real mounted lab ma dowieść
adoption/generation reload w tym samym PID. Production Python/gate bez zmian.
Automatyczne powiadomienia storage i niezależny pool audit nadal niegotowe.

## 2026-12-12 — odbiór końcowy bieżącego etapu

Frontend followup5b23b99 wdrożony Caddy-only po CI48983826083:19/19success;
backend15d4f15 i root storage zachowano. Publiczne assety sprawdzone SHA256,
komunikaty pełnego dysku dostępne w JS. Daily backup20261212T140929Z przeszedł
niezależną weryfikację, timer enabled/active. Offsite nadal nie skonfigurowany.
Realny CI potwierdził eksperymentalną Rust shared binding attestation; produkcja
nadal Python, backend gate aktywny. Wymagane dalej: dynamic adoption/independent
pool audit, production runtime handoff/gateway oraz300site/full restore tests.
Nie oznacza to ukończenia całej modernizacji ani potwierdzenia300sites.

## 2026-12-12 — eksperymentalna atestacja shared static

Dodano root-only Rust account reader ze świeżym manifest/ready/generation oraz
kontrolą UID i inode source/target przed i po open. Lokalnie26tests/Clippy/fmt/check
passed. CI real mountlab oczekuje uruchomienia. Backend rust+account pozostaje
zablokowany; nowe projekty wymagają restart reader i nie ma niezależnego audytu
loop BACK-FILE. Produkcja pozostaje Python; tej zmiany nie wdrażano.

## 2026-12-12 — nowy interfejs wdrożony

Wdrożono app15d4f15 po CI48982589765:19/19success. Zachowano .env,
autoryzację Microsoft, wspólny dysk i bazy. Public JS/CSS sprawdzone SHA256
względem obrazu;2istniejące strony statyczne HTTP200. Po uruchomieniu serwera
przez operatora zaobserwowano automatyczny start storage/Docker/platformy.
Backup kodu/ustawień i stare obrazy pozostają root-private. Rust writer oraz
Rust static reader w production nie są aktywowane. Szczegóły:
`docs/test-results/deployment-2026-12-12-design.md`.

## 2026-12-12 — serwer celowo wyłączony przez operatora

CI48982219070 (37659a3) zakończył się success19/19.
Operator potwierdził wyłączenie serwera do późniejszego uruchomienia. Dalsze
prace i CI są lokalne/GitHub; redesign nie został wdrożony. Review dodało
kontrast publicznego logo w jasnym motywie i jednoznaczne linki HTML/PHP dla
czytników ekranu. Nie zmieniano konfiguracji sieci ani danych serwera.

## 2026-12-12 — redesign według DESIGN.md i Ponytail

Opracowano kanoniczny DESIGN.md: grafit/niebieski, dwie czytelne palety,
bez nowych zależności. Wspólny AuthBrand zastępuje trzy powtórzenia. Overview
pobiera real capacity i kieruje pełne typy do istniejących wniosków; PHP link
wybiera PHP. Aktualizacje zwijają się natywnym details. Typecheck/build/Monaco
passed;14smoke+4wnioski+2theme design scenarios w Chromium passed.
Nie wdrożono jeszcze nowego designu. Public health przed wdrożeniem zwrócił530;
przyczyna niepotwierdzona. Szczegóły: docs/FRONTEND_REDESIGN_2026-12-12.md.

## 2026-12-09 — background supervisor przeszedł real CI

CI48260674986 (de1c288) zakończył się success19/19, w tym rzeczywisty
PG/Bollard/Unix peer: dwa raportowane background ticks przy aktywnym HTTP lease,
automatyczny manual drain po completion i shutdown owned task. Lokalnie16testów
supervisor, fmt, Clippy i backend TypeScript passed. Rust writer nadal nieaktywny.
Kolejny security gate: rust static reader nie ma ready-binding attestation dla
account pools; kombinacja rust+account jest jawnie odrzucana do czasu implementacji.
Python reader pozostaje wybrany na publicznym serwerze. Osiem transport/usage
testów passed; nowy gate oczekuje pełnego CI.

## 2026-12-09 — kolejny krok Runtime Manager (przed odbiorem CI)

W disposable executable uruchomiono rzeczywistą owned pętlę supervisor zamiast
ręcznych sweep. Bounded watch przechowuje tylko ostatni raport; fixture wymaga
dwóch zakończonych ticków chroniących aktywny HTTP lease, następnie automatycznego
manual drain po completion i potwierdzonego shutdown. Idle timeout nadal600s,
skrócono tylko laboratoryjny scan interval. Produkcyjny Rust writer nieaktywny.
Dodano request-local coalescing wspólnego dysku: lista własnych projektów wykonuje
jeden odczyt agregatu bez cache między HTTP requests; cudzy agregat ukryty.
Nowe zmiany nie są jeszcze wdrożone na serwerze; odbiór real Docker czeka na CI.

## 2026-12-09 — wspólny dysk aktywny na serwerze

Wdrożono6422a7c: do5projektów współdzieli jeden pool1200MiB, bez równych
przydziałów. Istniejący obraz przeniesiono bez formatowania, z fingerprintem
plików i zachowaniem UUID/owner. Broker/backend account mode zdrowe; publiczny
health wszystkie5ok. Po maintenance uruchomiono istniejący Tunnel bez zmianyDNS.
Kopia account20261209T080401Z zweryfikowana; istniejąca strona HTTP200
i zgodne SHA, identyfikatory projektu bez zmian. Microsoft initiation200
z PKCE/state/nonce; pełnego logowania ucznia nie wykonywano.
CI48256580706:19/19success. Szczegóły i granice w
`docs/test-results/deployment-2026-12-09-shared-storage.md`.
Rust writer pozostaje wyłączony; nie potwierdzono300sites ani pełnego restore.

## 2026-12-09 — wspólny dysk: integracja i migracja przed aktywacją

CI2475ccb (47785701084) zakończył się success. Dodano wspólne statystyki konta,
bez ujawniania agregatu współpracownikom, oraz UI bez dzielenia1200MiB na projekty.
Przygotowano offline migrator zachowujący obraz/inody, pending fence i rollback
przed publikacją; backup/restore ma jawny format account. Nowe mount/restore
proofy muszą przejść CI przed migracją publicznego konta. Serwer nadal używa
legacy storage i release8027c49; nie potwierdzono jeszcze aktywacji account mode.

# Bieżący stan ZSTI Host

## Подключение общего пула — 7 декабря 2026

В работе явный STORAGE_MODE=account: backend проверяет протокол/квоту брокера до listen, передаёт актуального владельца из PostgreSQL и использует отдельные account-операции, которые старый брокер не сможет исполнить как legacy allocate/archive. Добавлены owner-deduplicated SQL budget и shared admission без равных долей. Root-брокер монтирует ready пулы, изолирует незавершённые binding, использует noatime и сохраняет private snapshot при удалении проекта; журнал freeze/thaw восстанавливает прерванную операцию. Режим не включён на сервере: CI, UI, backup/restore и миграция ещё в работе. Legacy unit22tests и TypeScript passed; новые PostgreSQL/ядровые lifecycle checks ожидают CI.


## Shared account pool core — 7 grudnia 2026

Zaakceptowana semantyka: do5projektów współdzieli1200MiB według sumy użycia, bez dzielenia na równe części. acb89db i CI47780000821 przeszły wszystkie19jobs. Rzeczywisty moduł tworzy/montuje pool, utrwala mapę/generation, binduje projekty, odmawia obcego account/stale generation/przekroczenia globalnego budżetu;1GiB+10MiB, ENOSPC, drugie konto i fresh-process remount/restore passed.

To jeszcze nie funkcja publicznego backendu: storage.py nie importuje modułu, a istniejący projekt pozostaje w starym obrazie. Następne wymagane prace: wspólny lock z legacy, admission/statystyki bez sumowania per-project przydziałów, archive/delete, backup/restore i zweryfikowana migracja. Nie zmieniono ani nie zmniejszono danych na serwerze. Użytkownik nadal może widzieć brak przydziału w starym modelu do czasu migracji.


## Wspólny pool konta — 7 grudnia 2026

Dodano rzeczywisty CI eksperyment jednego ext4 filesystemu na konto: dwa projekty różnych UID używają1GiB+10MiB bez równych przydziałów, pełny pool ma zwrócić ENOSPC, a inne konto nadal przyjmuje zapis. To etap wyboru/odbioru mechanizmu, nie aktywowany storage engine ani migracja produkcyjnych danych. Wynik realnego CI jeszcze nieznany. Integracja brokera, admission, mount recovery i backup/restore jest kolejnym etapem; szczegóły w docs/SHARED_ACCOUNT_STORAGE.md.


## Public application update — 7 grudnia 2026

Za oddzielną zgodą operatora wdrożono aplikacyjną część8027c49 na istniejącym serwerze. Backup kodu/ustawień/obrazów i finalna kopia danych zweryfikowane; migration na kopii PG passed. Public panel/health i istniejący statyczny projekt HTTP200; apex301→www; Microsoft start z właściwym callback iPKCE passed. PostgreSQL/MariaDB/Tunnel zachowano, bez zmian OS/SSH/firewall/DNS. Rust writer nadal nieaktywny. Szczegóły i ograniczenia: docs/test-results/deployment-2026-12-07.md.

Nowe wymaganie: do5projektów współdzieli1200MiB według sumarycznego użycia, bez równych przydziałów. Dotychczasowy obraz projektu zajmuje cały przydział mimo małego użycia. Nie zmieniono danych ani nie zmniejszono filesystemu; potrzebny kernel-enforced account pool oraz sprawdzona migracja, nie tylko inny licznik UI.


## Crash fence — 7 grudnia 2026

Dodano trwały marker runtime-recovery.required przed pracą restricted executable. Proces fsyncuje marker i katalog; crash albo zwykłe zakończenie nie kasuje go automatycznie. Ponowna aktywacja wymaga niezależnego potwierdzenia quiescence. Test rzeczywistego kill pokazuje: kernel writer lock zostaje zwolniony, ale marker blokuje nowy start. Produkcyjny daemon, trwałe odtworzenie aktywnych sesji i handoff legacy pozostają otwarte.


## Targeted wake admission — 7 grudnia 2026

HEAD c8866e1 przeszedł oba pełne CI47766182006/47766188122 po19jobs, podobnie5ed90eb:47765976018/47765984089. Potwierdzono fresh approved guard w rzeczywistym PHP/PG/Bollard executable i odmowę dokładnego resource drift.

Kolejna poprawka usuwa skan całej floty z gorącej ścieżki wake: approved_project pobiera wyłącznie konkretny projekt i właściciela, zachowując RR/read-only, timeout i pełną kontrolę recipe. Inny projekt w pending/uncertain, bez bootstrap albo z błędną polityką nie blokuje tej operacji. Startup nadal wymaga pełnej weryfikacji floty; to nie zezwolenie na dynamiczne przejęcie obcych zasobów. Lokalnie5guard tests, fmt iClippy passed; rozszerzony realny PG fixture oczekuje CI.


## Zatwierdzona polityka PHP — 7 grudnia 2026, kolejny krok

CI `7c26a78` (47765188833/47765193124) i `c7ee661` (47765351687/47765358702) zakończyły się success po19jobs: realny mixed PHP + zatrzymany SFTP, PostgreSQL, SSH/key rotation, browser i dependency audit. Przyczyna Docker API została usunięta bez osłabienia izolacji.

`fce1f7a`/`0cd8318`: Rust odczytuje prywatną approved konfigurację PHP; dodatkowy --audit-approved-php nie ma legacy fallback, sprawdza niezależne pins i dokładne CPU/PIDs, a rewalidacja obejmuje generation. Rzeczywisty fixture PostgreSQL przeszedł już w CI47765659720. `5ed90eb` połączył również fresh approved admission z actual executable wake; lokalne5guard tests i8audit tests oraz Clippy przeszły. Cały realny CI dla tej nowszej integracji pozostaje w toku.

Następne zależności: ciągły lifecycle/handoff writera i dynamiczna flota/obrazy; rzeczywiste leases gateway/SFTP/terminal; niezależne crash recovery; backup/restore/rollback nowych metadanych i końcowy pełnostosowy test wydajności. Brak zmian serwera i deklaracji gotowości na300witryn.


## Aktualizacja — 7 grudnia 2026

Etap 3–4: Runtime Manager i bezpieczne przekazanie zarządzania. CI dla `aa928ca` (47705553458/47705556790) oraz `0710e1a` (47705827378/47705832664) przeszedł wszystkie 18 zadań, w tym rzeczywisty executable PostgreSQL + PHP + prywatny Unix API. Następna próba z rzeczywistym zatrzymanym SFTP ujawniła niezgodność wersji Docker API; poprawka `b575b58` jawnie przypina wersję w rzeczywistych żądaniach Bollard. Nowy mixed-fleet CI nadal wymaga potwierdzenia. Historyczne wyniki poniżej odnoszą się do wskazanych rewizji, nie do bieżącego HEAD.

Rzeczywiste provisioning backendu zapisuje teraz prywatną, generacyjną konfigurację runtime, używa zatwierdzonego immutable image ID i weryfikuje tożsamość usuwanego kontenera przy przebudowie. Niepewne mutacje i tworzenie po restarcie nie uruchamiają automatycznego kasowania danych. Publikacja sprawdza ponownie właściciela, uprawnienie konta i stan projektu w transakcji. UI zachowuje polskie stany przejściowe i blokuje niebezpieczne ponowienie Start/Restart.

Otwarte zależności: odczyt nowej prywatnej polityki PHP przez Rust, ciągły lifecycle/handoff writera, rzeczywiste leases gateway/SFTP/terminal, recovery niepewnych operacji, pełny restore/rollback i końcowe testy obciążenia. Produkcyjny serwer pozostał bez zmian; nie potwierdzono pojemności 300 witryn.


## Zdalna aktywność i poprawki realnego CI — 6 grudnia 2026

Dodano do prywatnego Runtime API bounded Reserve/Start/Status/Complete dla HTTP/SFTP/terminal/background. Rejestr jest własnością coordinatora oraz supervisora: disconnect, utrata ACK, zamknięcie routera i upływ czasu nie zwalniają aktywnej ochrony. Tylko jawne potwierdzenie backendu kończy Active; Reserved ma60s TTL, limit256global/16project. Kolejne Start tego samego tokena nie powtarza wake. Świeże admission odrzuca zablokowany/ręcznie zatrzymany projekt przed rezerwacją. Executable wykonuje cały protokół przez rzeczywisty Unix socket; produkcyjni consumers pozostają niepodłączeni.

Realny CI wykrył i naprawiono dwa problemy: entrypoint PostgreSQL wymaga domyślnego Unix socket podczas init, oraz pięciosekundowy timeout Bollard był krótszy od dziesięciosekundowego stop. Zachowano networknone/noTCP i wymagane sprawdzenia; mutacje używają20s transport/deadline, jawnego SIGTERM i10sgrace, inspect ma własne5s. Nowe focused activity4tests i dodatkowe admission/transport regression passed lokalnie. Ostateczny zintegrowany wynik CI pozostaje w toku; raport docs/test-results/runtime-executable-2026-12-06.md.

## Rzeczywista kompozycja Runtime Manager — 6 grudnia 2026

Połączono w istniejącym executable realne SQLx intents, pełne VerifiedFleet, shared WriterLock, LinuxMetrics/ledger, Scheduler, recovery, DurableCommands i supervisor w trybie ściśle ograniczonym do disposable CI. Scenariusz wykonuje rzeczywiste wake i manual drain chroniony aktywnym HTTP lease, a następnie potwierdza stop i odmowę auto-wake. Dodano prywatny API enable/stop z kernel Unix peer credentials, CAS i bounded admission; rzeczywisty executable używa tego Unix HTTP transportu dla manual stop;  nie wystawiono wake bez protokołu leases. Lokalne focused tests API6/6 i CLI refusal2/2 passed; rzeczywisty nowy scenariusz Docker+PG oczekuje wyniku CI. CI47703400152 i47703405543 dla wcześniejszego2f46a00 zakończone success. Production writer pozostaje wyłączony. Szczegóły: docs/RUNTIME_EXECUTABLE.md.

## Integracja źródła PHP — 6 grudnia 2026

Dodano read-only SQLx snapshot PHP: istniejący intent, właściciel, immutable container ID, slug i przydziały dysku/RAM. Skan zachowuje konta zablokowane oraz ręcznie zatrzymane projekty; brak bootstrap, drift i niepoprawne rekordy blokują przejęcie. Obraz i sieć wymagają niezależnych przypięć wdrożenia. Walidator PHP sprawdza teraz również pełne Entrypoint/Cmd/Env, z oczekiwaniami z zatwierdzonego obrazu i zaufanej konfiguracji projektu. Lokalnie 5 testów store oraz 15 PHP, 5 fleet i 4 startup passed. Rzeczywista rozszerzona próba PostgreSQL i Docker pozostaje w CI. Nie włączono writera ani nie zmieniono serwera. Istniejący binary obsługuje teraz --audit-php z niezależnymi przypięciami obrazu/sieci, dwoma discovery i rewalidacją DB; nowe7 component tests passed. Cały CLI Docker+PG nie ma jeszcze realnego pozytywnego acceptance; szczegóły w docs/PHP_AUDIT.md.

## Native SFTP audit w istniejącym Rust executable — 6 grudnia 2026

Dodano opt-in --audit-native-sftp do zawertun-runtime-inspector: rzeczywisty bounded SQLx read-only/repeatable-read snapshot prywatnej konfiguracji, dwa pełne Docker discovery i ponowna walidacja całej konfiguracji PostgreSQL. Klucz/komenda/Env oczekiwane pochodzą z bazy i osobno zatwierdzonego immutable image ID, nie z badanego kontenera. Brak private policy, pending/uncertain, drift, nil UUID, podwójne porty/IDs i running zablokowanego konta powodują odmowę. Współdzielone walidatory zachowują ścisłe wymagania sieci/volume i RestartPolicy=no; legacy unless-stopped nie jest automatycznie poprawiane.

To jednorazowa diagnostyka AppArmor, bez nowego daemona, socketu publicznego i Docker/DB mutacji. Sukces podaje tylko liczniki oraz writer_ready=false/host_attestation=false; nie tworzy VerifiedFleet. SELinux MCS wymaga niezależnego źródła polityki i ten tryb go jeszcze nie obsługuje. Lokalnie fmt/Clippy workspace-all-targets,14 testów audit i14 companion profile passed. CI47685055678 oraz47685060615 dla c74d2ec zakończyły się success po18 jobs. Rust workspace241passed +1 jawnie ignored external-Docker test; osobny realny Docker test oraz3 testy PostgreSQL przeszły. Rzeczywisty executable przeszedł5 kolejnych pozytywnych auditów jawnie przypiętej konfiguracji oraz odmowy restart/key/uncertain; zachowano SSH/chroot/key-rotation/restore testy. Poprawiono realnie wykryte różnice: daemon volume Mode=z (wyłącznie AppArmor bez SELinux labels), nieprzypięty initial port pozostaje odmową, Mounts metadata porównywane bez zależności od kolejności po walidacji obu snapshotów. Nie osłabiono SELinux, kontroli source/permissions ani fixed-port invariant. Nie uruchomiono nic na production. Instrukcja i granice: docs/NATIVE_SFTP_AUDIT.md.


## Admission po odtworzeniu — 6 grudnia 2026

Generator Caddy korzysta teraz z aktualnego join projects/users i nie publikuje routingu kont disabled/banned; dotyczy to również bezpośrednich ścieżek PHP omijających backend. Zmiana obowiązuje po zwykłym zweryfikowanym reload, nie usuwa automatycznie starego pliku konfiguracji. Naprawiono rzeczywistą ścieżkę restoreRuntime: snapshot state=running nie wystarcza do ponownego uruchomienia app/SFTP. Przed każdym startem sprawdzany jest aktualny właściciel, disabled/ban, runtime/mode i ręczne zatrzymanie. Blokady user→project pozostają do zakończenia callback start w wyłącznym trybie operator restore; nie zmienia się danych/quota/desired state, niedostępne konta pozostają zatrzymane. Utrata połączenia, globalny PostgreSQL transaction_timeout, kill procesu lub niepewny wynik brokera wymagają przerwania restore i niezależnego reconciliation; best-effort stop nie dowodzi quiescence. Nie jest to atomowa transakcja Docker/PostgreSQL ani pełny restore acceptance.

Lokalnie backend164/164 i TypeScript passed; dodano PostgreSQL fixture z dwoma pools, blokadą konta w trakcie start, drift właściciela/typu, expired/permanent ban, manual stop i lock timeout. CI47682116168 dla4f608e9 zakończył się success we wszystkich18 jobs, w tym nowy rzeczywisty PostgreSQL admission/routing fixture, Docker/SFTP, Rust, browser i dependency audits. Pierwszy route fixture CI47681961310 wykrył Result subclass zamiast plain array; poprawiono źródło bez osłabiania negatywnej asercji. Źródła zapisano w Git bundle; production bez zmian. Następny krok trusted inventory wymaga spójnego SQLx snapshot i pełnej polityki PHP/companion; istniejącego wymogu RestartPolicy=no nie wolno obniżyć dla legacy unless-stopped.


## Node writer drain — 6 grudnia 2026

Rzeczywisty broker zamyka admission przy SIGTERM/SIGINT i czeka na przyjęte handlers, kolejkę, pełne odpowiedzi Docker i upgraded sockets. Oddzielny rejestr exec nie znika po zamknięciu terminala; drain wymaga niezależnego Running=false. Timeout/przedwczesne zakończenie mutacji lub niepotwierdzony stan exec pozostawia sticky uncertainty i proces z flock zamiast deklarować bezpieczne zakończenie. Wprowadzono atomowe rezerwowanie limitu256 exec oraz epoch chroniący nowszy start przed opóźnionym inspect. Osobny znacznik start/transport blokuje usunięcie exec również podczas dispatch; zakończenie odpowiedzi ponownie zmienia epoch i wymaga świeżego inspect. Polling exec występuje tylko podczas shutdown albo ograniczonego odzyskiwania pełnego limitu.

Lokalnie36/36 testy brokera, w tym13 nowych regresji Unix HTTP/upgrade/concurrency, syntax i diff checks passed. Docker lab potwierdził prawdziwy idle SIGTERM exit0 i ponowne przejęcie lease. CI47678982431 dla f59c99c zakończył się success we wszystkich17 jobs; zachowano rzeczywisty SFTP i SIGKILL test. Wszystkie13 regresji drain przeszły także10 powtórzeń lokalnie. Nie jest to pełne handoff ani host attestation: SIGKILL/Docker stop timeout może wymusić zakończenie; niezależne recovery, restart policies, inventory oraz HTTP/SFTP/background leases nadal blokują uruchomienie Rust writera. Nie zmieniano production.


## Trwała konfiguracja native SFTP — 6 grudnia 2026

Dodano prywatną tabelę desired/applied SFTP z generation fence, blokadami user→project→configuration i atomowym zapisem portu. Rzeczywisty workflow zapisuje zamiar przed Docker, sprawdza niezależnie zatwierdzony obraz/sieć oraz nie usuwa kontenera po niepewnym commit. Nie odtwarza zaufanej konfiguracji z Docker Env. Uzupełniono ograniczony broker o read-only ID obrazu i filtrowane parametry skonfigurowanej sieci SFTP. Ponowne sprawdzenie blokady konta przy finalizacji zapobiega zatwierdzeniu startu po cofnięciu uprawnień; operator restore pozostaje zapisanym osobno trybem tworzenia zatrzymanego kontenera.

Lokalnie: backend162/162, broker23/23, TypeScript backend/frontend i bash syntax OK. Dodano rzeczywisty PostgreSQL concurrency fixture i disposable Docker/SSH test transferu, chroot, rotacji kluczy, zachowania plików/host key i stopped restore. CI47673169615 dla d582b86 zakończył się success we wszystkich17 jobs, w tym rzeczywisty transfer SSH, odmowa obcego/starego klucza, chroot, rotacja, zachowanie plików/host key/portu i wznowienie stopped restore. Pierwszy CI47672944151 zachowano jako failure: przed provisioningiem odrzucił niebezpieczne ancestry /opt GitHub runnera; jednorazowa VM teraz hardenuje /opt przed testem, bez osłabiania kontroli. Nie jest to pełny backup/restore ani test 300 witryn. Rust executable nadal read-only; trusted fleet collector i pełne quiescence/lease handoff pozostają blokadami. Nie zmieniano production.


## Wspólny lock Node/Rust — 6 grudnia 2026

Rozpoczęto warunek konieczny integracji executable: rzeczywisty Node broker z nowego obrazu przechodzi przez launcher flock zgodny z Rust WriterLock. Prywatny named volume runtime_writer nie jest montowany do backendu. FD9 pozostaje przy procesie Node; drugi broker odpada przed unlink socketu. Launcher odrzuca links/hardlinks i niebezpieczne permissions; main Node sprawdza odziedziczony descriptor przed zmianą socketu. Nie usuwa lock file ani nie używa stale PID files.

Lokalnie219 Rust tests,21 Node broker tests,fmt/Clippy i odmowa testu Docker poza disposable CI przeszły. Pierwszy CI47664617636 potwierdził Docker image/lease/SIGKILL, lecz ujawnił fork/exec race w Rust Drop lock. Dodano jawny owner-PID-scoped unlock i deterministyczną regresję; poprawiony CI47665350065 dla8ca3564 zakończył się success we wszystkich16 jobs. To NIE jest pełny Runtime Manager executable/handoff: stare obrazy, Docker restart policies, kończące się mutacje, SFTP/terminal leases oraz trusted inventory collector nadal blokują przełączenie. Nie uruchomiono nic na production. Raport: docs/test-results/shared-writer-2026-12-06.md.


## Supervisor i bariery komend — 6 grudnia 2026

Potwierdzono i naprawiono race: idle/manual-drain supervisor ignorował command fence i mógł zatrzymać projekt podczas niepewnego CAS. Candidate i worker ponownie sprawdzają barierę; decyzja o przyjęciu stop jest atomowa z fence. Już przyjęte operacje kończą się normalnie. CommandFenced trafia do osobnego licznika deferred; inne błędy nie są ukrywane. DurableCommands wydaje jeden supervisor z tym samym, uporządkowanym inventory bez ujawniania raw controller. Powtórne attach, również przez clone, jest odrzucane; wymiana po zamknięciu wymaga pełnego recovery.

Lokalnie214 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. Dodano6 regresji obejmujących bariery, późno przyjęty worker, normalny koniec wcześniej przyjętego stop, SFTP drain, niepewny enable i pojedynczy attach. CI47663352675 dla f9e3212 zakończyło się success we wszystkich16 jobs, w tym rzeczywisty PostgreSQL i Docker. Executable pozostaje read-only, serwer bez zmian. Raport: docs/test-results/idle-command-integration-2026-12-06.md.


## Trwałe komendy runtime — 6 grudnia 2026

Dodano DurableCommands: PostgreSQL CAS przed lokalnym enable/stop, jeden zaakceptowany rozkaz na projekt i globalnie32, bez nieograniczonej kolejki. Rozłączenie/timeout klienta nie anuluje przyjętej komendy ani nie zwalnia jej slotów. Niepewny commit, drift/deletion lub błąd zastosowania blokuje dalsze komendy/wake/leases projektu do niezależnego recovery. Potwierdzony stale CAS/account rejection pozwala na bezpieczną nową próbę. Lista właścicieli pochodzi z odzyskanego controller, nie z parametrów klienta.

Nowa regresja najpierw potwierdziła race: stary queued wake mógł uruchomić kontener podczas oczekiwania manual stop na DB. Fence instalowany przed CAS unieważnia stary epoch i blokuje świeże wake/leases, zachowując istniejące operacje/sesje. Fence pozostaje przy niepewności. Lokalnie208 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. CI47662582789 dla2b7b7e0 zakończyło się success we wszystkich16 jobs, w tym rzeczywisty PostgreSQL i Docker; executable nadal read-only, serwer bez zmian. Raport: docs/test-results/durable-commands-2026-12-06.md.


## Composed runtime startup — 4 grudnia 2026

PreparedRuntime łączy jeden VerifiedFleet z pinned Bollard, ledgerem PHP + wszystkich running companions i dokładnym RecoveryPlan. Nie udostępnia operations/controller przed pełnym odzyskaniem stanu; PendingRecovery nadal wymaga jawnego potwierdzenia session quiescence. Writer lease pozostaje własnością przygotowanego/recovered managera. Nie uruchamia zatrzymanych SFTP/net2ftp; ich start wymaga nowego pełnego inventory i rezerwowania zasobów.

Test integracyjny wykrył utratę ResourceDenied na granicy scheduler/controller. Dodano ograniczone klasy wyniku, wspólne dla wszystkich coalesced waiters; zachowano poprzednie API scheduler i wszystkie limity. Test wcześniejszego ogólnego OperationFailed teraz wymaga dokładnego ResourceDenied. Lokalnie198 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. CI47319556955 dla fa1cba8 zakończyło się success we wszystkich16 jobs, w tym composed startup z rzeczywistym Docker/PSI/cgroups v2; executable nadal read-only. Szczegóły: docs/test-results/runtime-startup-2026-12-04.md.


## Wnioski i weryfikacja inventory — 4 grudnia 2026

Dodano rzeczywisty workflow wniosków: PostgreSQL, historia i powiadomienia, panel ucznia/admina, rezerwacja24h oraz atomowe zużycie przy tworzeniu projektu. Zwykłe tworzenie uwzględnia rezerwacje; nieudany provisioning oddaje miejsce dopiero po potwierdzonym cleanup. Odmowa brokera lub brak budżetu oznacza waiting, nie przekroczenie limitów. Migracja jest addytywna; istniejące konta/dane zachowane.

Rust discovery odczytuje także zatrzymane kontenery przez przypięte ID. Fleet verifier wiąże PHP/SFTP/net2ftp, sieci i key volumes z niezależną zaufaną konfiguracją. Nie przejmuje jeszcze roli produkcyjnego writera. Lokalne wyniki:192 Rust passed +1jawnie ignored Docker lab, Clippy/fmt OK,148 backend passed,2 rzeczywiste PostgreSQL test suites passed, frontend typecheck i18 browser checks passed. CI47318129317 dla de964ab zakończyło się success we wszystkich16 jobs, w tym rzeczywisty fleet discovery/Docker i browser-interface. Szczegóły: docs/test-results/requests-fleet-2026-12-04.md. Brak zmian serwera i brak potwierdzenia pojemności300.


## Code-only release packages — 4 grudnia 2026

Dodano create/verify dla deterministycznego archiwum kodu z niezmiennego commitu i SHA-256 każdego pliku. Odczyt pochodzi z Git objects, nie z working tree; .env, live data/backups, caches, dependencies i historyczne versions są wyłączone. Verifier czyta nagłówki po512B i payload strumieniowo; odrzuca links/PAX/GNU/traversal, duplikaty, uszkodzenia i dodatkowe gzip/tar dane przed ich użyciem.13 testów offline przechodzi; pełny Python suite67 passed. CI dodatkowo buduje i sprawdza realny pakiet repozytorium. To integralność/provenance, nie podpis wydawcy; wymagany jest zaufany expected-sha256. Brak extract/deploy/rollback i brak zmian serwera.

## Fail-closed installer rollback — 4 grudnia 2026

Usunięto ryzyko zdjęcia firewall guards przy istniejącym managed runtime. Automatyczny host-config rollback jest ograniczony do przygotowania hosta PRZED próbą startu platformy. Start zapisuje marker przez bezpieczne deskryptory i fsync pliku/katalogu przed Docker/systemd. Po próbie startu, nieznanej fazie, obecności writer/managed/restartable containers lub niepewnym Docker inventory rollback odmawia przed zmianami. Nie usuwa kontenerów użytkowników.21 sandboxcases i istniejące testy Ubuntu przeszły; dodano je do CI. To nie jest pełny rollback aplikacji/bazy; nie testowano go na produkcji.

## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Domknięcie ręcznego stop — 4 grudnia 2026

Supervisor rozróżnia idle sleep i dokończenie istniejącego manual stop. Po opróżnieniu HTTP/SFTP/terminal/background leases dokańcza stop bez czekania600s i bez ponownego narzucania starego desired state. Nowe wake pozostają zabronione do jawnego enable; nowszy enable nie jest cofany przez zaległy drain. Zatrzymanie już przyjęte do wykonania zachowuje blokady po timeout; enable jest kolejkowany za operacją. Dodano3 regresje, dotychczasowe testy zachowano. Biblioteka nie jest jeszcze aktywowana na serwerze.

## Potwierdzony realny Docker test — 4 grudnia 2026

Commit48582c0: oba CI runs47308200984/47308215285 zakończyły się success, w tym rust-docker-adoption. Rzeczywisty PHP HTTP działał przed i po Bollard stop/start, a kernel potwierdził UID/GID1000, no-new-privileges, seccomp i cgroups v2 memory128MiB/swap0/CPU0,25/PIDs64. Docker potwierdził OomKillDisable=None; poprawka obsługuje ten format bez zezwolenia na true. Walidacja sieci śpiącego kontenera przeszła bez rozluźniania NetworkID. To test jednego środowiska, nie pojemności300 ani całej izolacji.

Zebrano też read-only baseline fizycznego serwera: Ubuntu26.04.1, i5-4440/4CPU,13336MiB RAM, HDD465,8GiB, Docker29.10.1/cgroups v2. Nie zmieniano usług, danych, sieci ani konfiguracji. Instalacja /opt/zawertun-host nie ma metadanych Git; przed wdrożeniem wymagane są identyfikacja snapshotu, backup i sprawdzony rollback.

## Disposable Docker CI — 4 grudnia 2026

Dodano job rust-docker-adoption na jednorazowym GitHub-hosted Ubuntu24.04. Buduje istniejący PHP image i sprawdza realny HTTP, UID/GID, AppArmor/no-new-privileges/seccomp oraz efektywne cgroups v2 RAM/swap/CPU/PIDs przed i po teście Rust stop/start. Test wymaga jawnego opt-in, przypiętych lab IDs i etykiet; poza tym środowiskiem skrypt odmawia pracy. Zwykłe cargo test pokazuje ten przypadek jako ignored; osobny CI job uruchamia go jawnie z --ignored.

Lokalnie sprawdzono kompilację, Clippy, format, składnię bash i odmowę poza CI. Wynik rzeczywistego demona musi być odczytany z osobnego joba; nie utożsamiać go z syntetycznymi154 testami ani testem300 witryn/HDD. Nie zmieniano production.

## Idle supervisor — 4 grudnia 2026

Opcjonalna biblioteka uruchamia pojedynczy bounded round-robin sweep; domyślnie32 wpisy co30s, próg idle600s, oczekiwanie stop do30s. Niedawne/manual-stopped/sleeping/unknown i projekty z HTTP/SFTP/terminal/background lease są pomijane bez Docker. Controller ponownie sprawdza aktywność przed mutacją. Missed ticks są pomijane; timeout/shutdown nie anuluje przyjętego stop ani nie zwalnia jego WriterLock/slotu/budżetu.10 regresji przechodzi; pełny workspace i CI opisuje raport docs/test-results/idle-supervisor-2026-12-04.md.

Supervisor nie jest uruchomiony w executable/production. Korzysta z niezmiennego zaufanego inventory PHP: dodanie projektu wymaga kontrolowanego odświeżenia tego snapshotu. Próg600s nie jest gwarancją stop dokładnie w600. sekundzie: opóźnienie obejmuje ceil(N/batch)×interval i bounded waits. Pełny gateway i rzeczywiste leases wszystkich operacji, security inventory, DB/runtime handoff i realne Docker tests nadal są wymagane.

## PHP / network adoption checks — 4 grudnia 2026

Dodano czyste walidatory konfiguracji PHP i sieci: przypięty image/network ID, użytkownik1000:1000, read-only rootfs, CapDrop ALL/no-new-privileges, prywatne namespaces, brak devices/host portów, bezpieczne bind/tmpfs i baseline masked/readonly paths, zaufany profil AppArmor lub etykiety SELinux, rotacja logów. Restart policy musi być `no`; stare `unless-stopped` wymaga jawnego handoff, bez automatycznej zmiany danych/usług. Topologia sieci jest dokładna i uwzględnia brak endpoint śpiącego projektu.

19 nowych regresji oraz144 testy całego Rust workspace, fmt i Clippy przeszły. To syntetyczne Docker inspect, nie test izolacji kernela. Walidatory nie są jeszcze podłączone do startup executable; pełne inventory, rzeczywiste fixtures Docker/LSM, efektywne cgroups/seccomp, izolacja host gateway i wyłączny writer nadal blokują aktywację. Szczegóły: docs/test-results/runtime-configuration-2026-12-04.md.

## Immutable Docker targets — 4 grudnia 2026

BollardOperations otrzymuje niezmienny bounded registry project/owner→pełny container ID z zaufanego inventory. Inspect/start/stop adresują wyłącznie ID. Inspekcja odmawia przy zmianie ID/name/labels/state, a nieznany projekt lub obcy właściciel nie powoduje zapytania do Dockera. Cztery testy przez lokalny fake-Docker Unix socket sprawdzają rzeczywiste ścieżki Bollard i odmowy. To test protokołu, nie prawdziwego demona ani izolacji kontenerów. Pełny security inventory i przekazanie wyłącznego prawa zapisu nadal blokują aktywację.

## Docker resource profiles — 4 grudnia 2026

Dodano czysty verifier resource profile: exact project/owner/name/labels, immutable 64-hex container ID, rzeczywiste dodatnie Memory/NanoCpus/PidsLimit poniżej zaufanych ceilings, swap równy RAM oraz jednoznaczny stan. MilliCPU jest zaokrąglane w górę bez overflow. Stare projekty nie otrzymują milcząco nowych defaults; inventory musi używać faktycznych limitów.

To nie jest pełny security inventory ani aktywny writer. Nadal wymagane są sprawdzenia mountów, sieci, capabilities/seccomp, efektywnych cgroups, restart policy, kompletności listy oraz wyłączny handoff. BollardOperations używa teraz przypiętego immutable ID; nie uznaje samego resource profile za pełny security inventory. Nie włączono nowego runtime i nie zmieniono serwera.

Weryfikacja: 6 testów resource profile, pełne `cargo test --locked --workspace`, `cargo fmt --all --check` i workspace Clippy z `-D warnings` przeszły. Testy są syntetycznymi odpowiedziami Docker inspect, nie pomiarem rzeczywistych kontenerów. CI poprawki frontend `78b609e`: run47244783549 zakończony success, w tym browser-interface oraz oba audyty npm.

## Korekta po CI — 4 grudnia 2026

CI `47242869771` ujawnił nową advisory GHSA-hrxw-jjj6-2g2j obejmującą także DOMPurify 3.4.18. Poprzedni wynik audytu był pomiarem w czasie, nie gwarancją braku późniejszych advisories. Sanitizer zaktualizowano do 3.5.1, a Vite do 7.3.8; verifier nadal odrzuca stare prebuilt Monaco i sprawdza emitted ESM. Naprawiono synchronizację testu przełączania modeli edytora. Pełny npm audit: 0 findings; production build i verifier przeszły. Nie wyłączono testów ani progów audytu.

Stan prac na 4 grudnia 2026, gałąź `rust-core` oparta na `production-ready`.

## Oczekiwanie na start — 4 grudnia 2026

- Scheduler ogranicza także callerów czekających na wynik, nie tylko liczbę operacji. Domyślnie384 globalnie i64 na projekt; trusted new_bounded pozwala ustawić jawne limity. Permit globalny jest pobierany przed pierwszym await, owner jest sprawdzany przed zajęciem slotu projektu.
- Timeout/abort zwalnia tylko miejsce klienta, a przyjęte zadanie nadal zajmuje swój budżet. Słaby rejestr pul nie pozwala resetować limitu, gdy starsi callerzy jeszcze odbierają wynik. waiters() udostępnia licznik bez identyfikatorów.
- Sześć nowych regresji oraz dotychczasowe50 duplikatów przechodzą. Cały Rust workspace i Clippy przeszły. Gateway nadal musi osobno ograniczać przyjęte HTTP sockets/bodies i operacje poprzedzające wywołanie scheduler; nie wdrożono go na serwerze.

## Zależności i edytor — 4 grudnia 2026

- npm audit wykrył DOMPurify3.4.17 wewnątrz Monaco. Usunięto publikowanie starego gotowego bundle; pełny lazy ESM jest budowany z3.4.18 i sprawdzany po buildzie. npm audit obu aplikacji zwraca0, a CI odrzuca moderate i wyższe.
- Production Playwright potwierdził edycję, Ctrl+S, snippets, PHP, HTML/CSS completion i JSON/TS workers bez CDN. Test wykrył i naprawił stary callback Ctrl+S. Typecheck/build i verifier plików wynikowych przeszły. Raport: docs/test-results/dependency-audit-2026-12-04.md.
- Rust OSV:208 wersji w lock,1 finding libsqlite3-sys0.37.0,0 w aktywnym grafie. Ostrzeżenie pozostaje jawne, a CI blokuje włączenie SQLite; nie oznaczono zależności w lock jako naprawionej. Nie skanowano obrazów/hosta.

## HTTP Static Engine — 4 grudnia 2026

- Rust obsługuje weak ETag, Last-Modified, conditional304 i pojedyncze Range206/416 z bezpiecznego deskryptora, bez pełnego buforowania pliku. Backend przekazuje wyłącznie dozwolone nagłówki i statusy; Host/status projektu i blokada właściciela są sprawdzane także dla żądań warunkowych.503 zachowuje backpressure i otrzymuje Retry-After.
- 24 testy static crate oraz rzeczywista integracja backend→Rust na prywatnym socket przeszły. Raport i ograniczenia: docs/test-results/static-http-2026-12-04.md.
- Nowe statyczne projekty nie mogą wybierać osobnego Docker; istniejące static/docker nie są migrowane i zachowują dotychczasowe operacje.
- Brak cache routingu/metadanych, SPA/custom errors i kompresji. Keepalive/limity kolejek pozostają bez zmian do kolejnego pomiaru; nie wyłączano ochrony503. Feature flag nadal domyślnie Python i nie była przełączana na serwerze.

## Atomowa pojemność — 4 grudnia 2026

- Tworzenie rezerwuje rekord creating pod PostgreSQL advisory lock wraz z limitami total/static/PHP, świeżym max_projects właściciela, blokadą konta i alokacją dysku. Wszystkie statusy zajmują miejsce do faktycznego usunięcia. `/api/capacity` zwraca dostępność logiczną.
- Nowe domyślne wartości są zgodne w backendzie, przykładzie .env i brokerze/Compose: 300 kont, 300/200/100 miejsc, jeden projekt nowego konta, 30 aktywnych i 500MiB. Istniejące środowisko, max_projects i obrazy nie są migrowane. School-email i Entra używają tej samej blokady pojemności kont.
- Test realnego PostgreSQL z dwoma pulami potwierdził 12 prób przy dwóch miejscach →2 przyjęte; sprawdzono również limity konta, dysk, blokady, statusy i retry. Wyniki: docs/test-results/project-capacity-2026-12-04.md.
- Pełne300 kwot po500MiB nie mieszczą się w istniejącym twardym budżecie120GiB. Nie zwiększono go bez odbioru. System wniosków i administracja rezerwacjami pozostają nieukończone.

## Integracja intent i budżetu — 4 grudnia 2026

- Nowy cel: 300 kont, 200 statycznych i 100 PHP, do 30 aktywnych PHP z obniżeniem według budżetu. Nie potwierdzono pojemności całego stosu. Zależności i ograniczenia są w ARCHITECTURE.md; nie tworzymy pustych crate ani mikroserwisów dla każdej nazwy modułu.
- Controller wymaga guard PostgreSQL z bounded queries/timeouts przed kolejką i po oczekiwaniu. Leases i enable również sprawdzają intent. Dodano testy zmiany intent podczas kolejki, odrzucenia przed mutacją i starej odpowiedzi enable kontra nowszy stop.
- BudgetedOperations łączy ledger z operacjami kontenera: świeże metryki na ograniczonych blocking workers, zatrzymanie tokenu po anulowaniu/błędzie i release dopiero po potwierdzonym stopie. Test kompozycji controller+adapter sprawdza odmowę i ponowne uruchomienie po zwolnieniu miejsca bez zbędnego reconcile.
- Nowy test SQLx guard działa wyłącznie na jawnie wskazanej jednorazowej bazie; CI otrzymał osobny job dla obu integracji PostgreSQL. Wyniki realnego przebiegu są zapisywane w docs/test-results/runtime-budget-2026-12-04.md.
- Biblioteki nie są podłączone do executable/backendu. Nadal brak pełnego inventory/recovery, atomowej koordynacji zapisu DB↔Docker, odłączenia Node broker, gateway i testu z rzeczywistym Dockerem. Nie zmieniano serwera.

## Koordynacja runtime — 3 grudnia 2026

- Przegląd wykrył błąd scheduler: timer zakończonego zadania mógł wygasić późniejszy wake tego samego owner/project przed jego własnym terminem. Timer jest teraz związany z unikalną tożsamością wpisu; test z wirtualnym czasem odtworzył błąd przed poprawką i przeszedł po niej.
- Controller wymaga WriterLock i utrzymuje go również w przyjętych zadaniach start/stop po usunięciu wszystkich uchwytów. Dwa testy sprawdzają brak możliwości przejęcia blokady podczas takiej operacji i zwolnienie dopiero po jej zakończeniu. Blokada nadal nie obejmuje Node broker, Docker restart policies ani administratora.
- Controller jest połączony z lifecycle: wymaga rejestracji z zaufanym owner UUID i desired state oraz jawnego reconcile. Po restarcie projekty zaczynają od Unknown. Rejestr ma limit 10 000 projektów i nie resetuje istniejących stanów.
- Ręczny stop blokuje nowe leases i unieważnia oczekujące wake nawet po ponownym enable. Stop podczas startu czeka i wykonuje kompensujący stop. Błąd/panika mutacji wymaga jawnego reconcile. Przyjęty stop działa po anulowaniu klienta; limit wynosi osiem operacji.
- Leases HTTP/SFTP/terminal/background blokują stop; supervisor musi ponowić próbę po ich zakończeniu. Metoda idle_stop wymaga 600 sekund bezczynności i zachowuje Enabled, ale nie ma jeszcze podłączonego okresowego supervisora ani gateway utrzymującego leases.
- Dodano 12 testów koordynacji i osobny test sleep→wake z prywatnie skróconym okresem idle. To testy fake-adaptera bez kontenerów. Controller nie jest podłączony do executable/HTTP, PostgreSQL ani resource ledger. Jedyny właściciel Dockera i pełne odtwarzanie pozostają w toku. Serwer produkcyjny nie był zmieniany.

## Kontynuacja Rust core — 2 grudnia 2026

- Dodano opcjonalny Rust `runtime-store` dla PostgreSQL z wersjonowanym stanem projektu, CAS i stronicowym odtwarzaniem. Na oddzielnym lokalnym PostgreSQL 17.12 przetestowano 300 **syntetycznych** rekordów, współbieżną zmianę, blokadę konta i wykrycie rozjazdu ze starym backendem. Nie połączono jeszcze tej tabeli z Dockerem ani nie uruchomiono migracji na serwerze.
- Blokada zapisu Runtime Manager przeszła test między procesami i po SIGKILL, lecz obecny broker Node i restart Dockera jej nie przestrzegają. Executor planowania używa teraz kolejki round-robin per właściciel, ogranicza backlog, rozdziela wyniki według właściciela i wygasza oczekujące zadania. Testy obejmują kolejność fairness, kolizję właściciela i timeout przy działającym workerze. Lease maszyny stanów obejmuje też zadania w tle. Jedyny właściciel Dockera, bezpieczne usypianie i budzenie PHP nadal pozostają do wykonania.
- Dodano eksperymentalną bibliotekę operacji Bollard: starty idą przez kolejkę per właściciel, każda operacja ponownie sprawdza UUID i etykiety, stan po starcie/zatrzymaniu jest weryfikowany, a start/stop tego samego projektu są serializowane w procesie. Testy używają fałszywych operacji Dockera (2/2). Nie testowano z działającym Dockerem; moduł nie jest wystawiony w serwisie, nie podłączono go do PostgreSQL intent store ani ledger rezerwacji i nie może jeszcze zastąpić Node broker. Trzeba jeszcze połączyć ręczny stan i kolejkę tak, aby zatrzymanie anulowało oczekujący start, a po restarcie wymagać pełnej rekoncyliacji przed operacjami.
- W prywatnym Static Service dodano ograniczone ustawienia eksperymentalne i liczniki przyczyn HTTP 503. [Macierz pomiarów](docs/test-results/static-queue-matrix-2026-12-02.md) dla 10/30/50/100/300 syntetycznych klientów wykazała, że badane odrzucenia wynikały z pełnej kolejki, bez timeoutu. Przy 300 klientach pięć powtórzeń konfiguracji 8/64 dało od 0 do 48 odpowiedzi 503; 8/128 dało od 0 do 40. Keep-alive pozostał wyłączony domyślnie. Test dotyczy tmpfs na innym procesorze, bez HDD i pełnego stosu.
- Formularz projektu wyjaśnia teraz, dlaczego pokazuje 0 MB: istniejący obraz może mieć przydzielony cały limit 1,2 GB, nawet gdy konto ma mniej niż pięć projektów. Nie zmieniano istniejących obrazów ani danych na serwerze; automatyczna redystrybucja kwoty wymaga bezpiecznej operacji offline i osobnego odbioru.

- Backend może wybrać eksperymentalny Rust static reader przez `STATIC_DELIVERY_BACKEND=rust`; domyślny transport pozostaje Python. Projekt, host i stan weryfikuje backend, gniazdo jest prywatne, a brak usługi powoduje błąd i niejawnie nie włącza drugiego transportu. Rzeczywista komunikacja backend → proces Rust na prywatnym Unix socket przeszła test fixture. Normalny tryb Rust odmawia niezamontowanego katalogu i wymaga odrębnego ext4; rzeczywiste loop mounty, SELinux i odtwarzanie po restarcie nie zostały odebrane.
- Eksperymentalny listener ogranicza równoczesne połączenia i całkowity czas każdego do 15 sekund; testy z prawdziwymi Unix socketami obejmują powolne nagłówki, nieczytany strumień i zawieszony handler. Pomiar produkcyjny i długotrwałe DoS nadal nie zostały przeprowadzone.
- Przygotowano ograniczony read-only inspector Docker w Rust/Bollard. Sprawdza UUID i etykiety, nie ujawnia sekretów i nie udostępnia API Dockera. Przeszedł testy z fałszywym Docker API; nie uruchamia kontenerów i nie zastępuje obecnego brokera.
- Eksperymentalny ledger rezerwuje RAM i udział CPU pod blokadą z kontrolą PSI, limitów cgroups v2 i rekoncyliacją. Jest pamięcią jednego procesu, nie został połączony z Dockerem i nie stanowi jądrowej gwarancji; przed użyciem wymaga jednolitego managera i odtworzenia stanu po awarii.
- Maszyna stanów PHP rozdziela ręczne zatrzymanie i automatyczny sen; aktywne HTTP, terminal i SFTP blokują idle stop. Przeszła 10 testów stanów i współbieżności, lecz pozostaje w pamięci, bez połączenia z bazą, gateway lub Dockerem.
- Na lokalnym systemd user scope ograniczonym do 4 logicznych CPU, 13 GiB i bez swap porównano 300 syntetycznych katalogów i 300 klientów. Po dodaniu kolejki Rust zwrócił 2924/3000 oraz 2979/3000 poprawnych odpowiedzi, a po dodatkowym ograniczeniu czasu i 384 połączeń — 2941/3000; pozostałe odpowiedzi to 503. Nie stwierdzono OOM. To tmpfs i inny procesor, bez rzeczywistych użytkowników, PHP, baz, Caddy i HDD: [raport](docs/test-results/static-scope-300-2026-12-02.md).
- Krótki test 60 000 zapytań w 3 fazach po 20 000, 16 klientów i tym samym zakresie zasobów zakończył się bez błędów i OOM; około dziewięciu sekund testu nie potwierdza braku wycieków: [raport](docs/test-results/static-soak-4cpu-2026-12-02.md).
- Sprawdzenie 115 zależności `Cargo.lock` przez OSV 2 grudnia 2026 wykryło `RUSTSEC-2026-0592` w `url` 2.5.8; lockfile zaktualizowano do 2.5.9 i powtórne zapytanie nie zwróciło znanych podatności. To wynik w dacie sprawdzenia, nie pełny audyt bezpieczeństwa.
- Kontrole lokalne: 49 testów Rust i Clippy, 141 testów backendu i TypeScript, 22 testy istniejącego brokera Python, po dwa testy skryptu socketu i harnessu oraz pojedynczy test rzeczywistego połączenia backend–Rust. Nowe części Dockera używają fałszywego API, a test statyczny używa zwykłych katalogów fixture.
- Uruchamianie PHP na żądanie, bezpieczne usypianie, trwały stan, rzeczywiste Docker/SELinux, 300 kont i stron PHP, długie obciążenie oraz pełne odtwarzanie po awarii pozostają nieukończone. Zmiany nie zostały wdrożone na serwer.

## Rust core — stan eksperymentu

- Kopia całej historii Git przed utworzeniem gałęzi została zweryfikowana w `/home/zawe/Projects/backups/rust-core/pre-rust-core-20261202.bundle`. Serwer produkcyjny nie był zmieniany.
- Gotowe są izolowane biblioteki odczytu statycznego, kolejki i pomiaru presji zasobów oraz eksperymentalny serwer Axum wyłącznie do odczytu; nie są zamiennikami istniejących usług. Istniejące API, Entra, broker, bazy i migracje pozostają bez zmian.
- Pomiar 300 syntetycznych katalogów z plikami 1 KiB w tmpfs, na innym komputerze, wskazuje potencjał optymalizacji odczytu: szczegóły i błędy [w porównaniu](docs/test-results/static-rust-comparison-2026-12-02.md). Nie mierzono docelowego HDD ani obciążenia całego systemu.
- Uruchomienie PHP na żądanie, dynamiczna rezerwacja zasobów, pełne API Rust/SQLx/Bollard, 300 prawdziwych projektów, migracja i rollback Rust pozostają do wykonania i odbioru. Osobna VM nie jest obecnie dostępna.

## Przygotowanie do 300 jednoczesnych stron PHP — 2 grudnia 2026

- Cel operatora to 300 jednocześnie działających stron PHP. Obecny limit produkcyjny wynosi 60 kontenerów, a każdy projekt PHP ma limit 128 MiB. Sama suma takich limitów dla 300 projektów to 37,5 GiB; serwer ma około 13 GiB pamięci. Wyniki nie potwierdzają tej pojemności.
- W kodzie dopuszczono konfigurację do 300 kontenerów bez zmiany domyślnej wartości 60. Broker ogranicza jednoczesne inspekcje Docker do ośmiu, nadal sprawdza każdą rezerwację i zachowuje rezerwę pamięci hosta. Panel administratora ogranicza równoległe odczyty stanu projektów do dwóch dla wszystkich żądań administratorów.
- Testy kodu obejmują 300 syntetycznych rekordów, kolejność i ograniczenie równoległości; nie są pomiarem 300 kontenerów ani rzeczywistych stron. Test obciążeniowy wymaga oddzielnej maszyny o porównywalnych zasobach oraz uzgodnionego profilu ruchu.
- Twardy limit aktywnych obrazów wynosi 120 GiB; suma maksymalnych przydziałów 300 kont × 1200 MiB to około 352 GiB, bez baz i archiwów. MariaDB korzysta z osobnego współdzielonego obrazu 4 GiB i nie ma twardej kwoty dyskowej na użytkownika. Nie podnosić limitu na serwerze bez zmierzenia wolnej przestrzeni i opracowania kwot baz oraz kopii zewnętrznych.
- Te zmiany nie zostały wdrożone ani włączone w produkcji; wcześniejsze limity bezpieczeństwa pozostają aktywne. Szczegóły odbioru opisano w `docs/CAPACITY_300.md`.

## Zmiana adresu panelu i limitów — 2 grudnia 2026

- Wdrożono commit `e5301c6` na działającym serwerze. `www.zawertun.com` zwraca HTTP 200; `zawertun.com` i `host.zawertun.com` przekierowują do `www`, zachowując ścieżkę. Dotychczasowy testowy projekt nadal zwraca HTTP 200.
- Właściciel potwierdził dodanie callback URI `https://www.zawertun.com/api/auth/microsoft/callback` w Microsoft Entra. `/api/auth/options` pokazuje tryb Microsoft i zamkniętą rejestrację; test publicznego endpointu startowego zwrócił `redirect_uri`, `response_type=code`, scope `openid profile`, S256, state, nonce i challenge.
- Backend, PostgreSQL, MariaDB, Docker i storage zwracają `ok`; jednostki systemd hosta i Tunnel są aktywne. Faktyczne zakończenie wejścia kontem ucznia nadal wymaga testu użytkownika w przeglądarce.
- Ustawiono limit 5 projektów i 1200 MiB wspólnej puli konta. Po pełnej kopii migracyjnej obraz istniejącego projektu bezpiecznie zmniejszono offline z 4096 do 1200 MiB; po remount dane zachowały się (około 1,1 MiB zajętego miejsca), projekt zwraca HTTP 200.
- Istniejące konto zachowało UUID oraz rolę `admin`; login zmieniono na `O.Klufinskyi`, limit projektów na 5, a konfiguracja TOTP administratora jest zapisana.
- Nowe konta Entra dostają login z podpisanego `preferred_username` szkolnego konta (np. `oklufinskyi` → `O.Klufinskyi`); kolizja otrzyma sufiks oparty na `tid` i `oid`.
- Lokalny typecheck backendu, 136 testów jednostkowych/integracyjnych oraz produkcyjna kompilacja i typecheck frontendu zakończyły się powodzeniem. Kopia migracyjna znajduje się w `/opt/zawertun-host/backups/migration/20261202T193809Z`, konfiguracja przed zmianą i źródła — w `backups/system`.

## Aktualizacja Entra i konta administratora — 2 grudnia 2026

- Wcześniejszy stan `host.zawertun.com` i syntetycznego loginu został zastąpiony zmianą opisaną powyżej: panelem `www.zawertun.com` i loginem `O.Klufinskyi`.
- Konto zachowuje UUID i rolę `admin`; ustawiono TOTP administratora. Wartość sekretu aplikacji przekazana w rozmowie wymaga rotacji po przetestowaniu wejścia.
- Administrator logujący się przez Microsoft najpierw trafia do 10-minutowej sesji oczekującej. Backend nie udostępnia panelu przed poprawnym kodem TOTP. Pierwsze wejście wyświetla klucz rejestracyjny, zapisany szyfrowany w bazie; następne wejścia wymagają kodu z aplikacji.
- Nowy przepływ został wdrożony po przejściu TypeScript check, builda frontendu, testów OIDC/TOTP (22/22), testów frontendu (14/14) i integracji callbacku + administratora + MFA na odizolowanym PostgreSQL (1/1). Tymczasowy kontener i sieć testowa zostały usunięte.
- Backend i Caddy działają; backend jest healthy, strona publiczna zwraca HTTP 200, a tryb rejestracji publicznej pozostaje wyłączony. Nadal trzeba potwierdzić rzeczywiste logowanie szkolnym kontem. Ostatnie wcześniej zebrane próby callbacku kończyły się odmową; po włączeniu bezpiecznej diagnostyki nowej próby jeszcze nie było.
- Wdrożenie znajduje się w commicie `52bf483` (gałąź `production-ready`). Kopia poprzednich źródeł i tagi obrazów sprzed aktualizacji zapisane są w katalogu `/root` z prawami root-only.

## Odbiór na serwerze Ubuntu 26.04 — 2 grudnia 2026

- Po zgodzie operatora zatrzymano i usunięto poprzednią instalację Zawertun Host oraz Telegram Content Manager wraz z aktywnymi danymi. System operacyjny, SSH, reguły sieciowe administratora, DNS i domena pozostały nietknięte. Przed usunięciem zapisano kopie w `/root/zawertun-predeploy-20261202T1425Z`; pozostają one wyłącznie do awaryjnego rollbacku.
- Przygotowano nową instalację Docker CE 29.10.1 i Compose V2 2.40.3. Potwierdzono cgroups v2, AppArmor, build obrazów runtime, konfigurację host firewall guard i izolację sieci. Konfiguracja zawiera wygenerowane sekrety lokalne z prawami 0600; identyfikatory Entra podano w `.env`, a ujawniony client secret nie został zapisany ani użyty.
- Na serwerze uruchomiono tymczasowy Compose bez publicznego Cloudflare Tunnel. Wszystkie usługi osiągnęły stan healthy. Pełny przebieg integracyjny zakończył się wynikiem **25/25**; raport: [Ubuntu integration](docs/test-results/ubuntu-server-integration-2026-12-02.md).
- Test odkrył zawieszanie odpowiedzi SFTP przez `INPUT` host guard. Dodano wąską regułę `ESTABLISHED,RELATED` przed blokadą nowych połączeń z mostów `zh+`; test instalatora potwierdza kolejność reguł. Następny przebieg SFTP oraz pełna integracja przeszły.
- Po teście usunięto konta fixture, testowe projekty i bazy, kontenery, sieci, obrazy loop/ext4 i wolumeny Compose. Docker pozostał aktywny, a wymagany przez niego storage broker pracuje bez testowych mountów (około 17 MiB RAM).
- Po żądaniu operatora `zawertun-host.service` uruchomiono i włączono w `multi-user.target`; stack Compose działa, a `scripts/install-ubuntu.sh --check` zwrócił `ok` dla backendu, PostgreSQL, MariaDB, Docker i storage. Caddy mapuje porty wyłącznie na loopback (`127.0.0.1:80` i `127.0.0.1:8443`).
- Po żądaniu operatora uruchomiono istniejący Cloudflare Tunnel `zawertun-host`; `cloudflared.service` jest aktywna i włączona przy starcie. Istniejące rekordy `@`, `host`, `db` i `*` pozostawiono; ich opublikowane trasy poprawiono z niedostępnego loopbacku kontenera na usługę `http://caddy:80`. Zewnętrzny HTTPS zwracał HTTP 200 dla `host.zawertun.com` i `db.zawertun.com`; Cloudflare connector ma cztery zdrowe edge-połączenia. Porty serwera pozostają loopback-only.
- Backend pracuje w `AUTH_MODE=microsoft`; `REGISTRATION_OPEN=false`, `ADMIN_TOTP_REQUIRED=true`, identyfikatory Entra, callback URI i client secret są w root-only `.env` (0600). Właściciel dodał nowy redirect URI. `/api/auth/options` potwierdza tryb Microsoft; rzeczywiste zakończenie szkolnego logowania nadal wymaga próby w przeglądarce.
- `systemd-networkd-wait-online.service` nadal ma wcześniejszy status failed; jego konfiguracji nie zmieniano, ponieważ może należeć do sieci Tailscale/hosta.
- Cloudflare Tunnel działa, ale logowanie uczniów i konto administratora wymagają zakończenia konfiguracji Entra i testów operatora.

## Wykonane i sprawdzone lokalnie

- Zapisano i zweryfikowano kopię pełnej historii Git przed zmianami.
- Naprawiono remount brokera, rozdzielono archiwa i aktywny budżet dysku, dodano rezerwację bloków.
- Dodano cleanup nieudanego tworzenia projektów i odzyskiwanie po ponownym starcie backendu.
- Ujednolicono limity i przywrócono podział quota między projektami.
- Generator konfiguracji tworzy komplet podstawowych sekretów w pliku 0600.
- Nowe PHP korzysta z zaimplementowanego runtime Docker.
- Dodano odzyskiwanie lokalnego hasła, odwołanie sesji i TOTP administratora.
- Dodano Entra OIDC z PKCE S256, state, nonce, weryfikacją podpisu RS256, issuer, audience, terminu, tid, oid, acct, UPN i opcjonalnej grupy.
- Dodano jednorazowe powiązanie istniejącego konta z tożsamością Microsoft.
- Dodano alternatywę szkolnego e-maila z obowiązkowym potwierdzeniem.
- Bieżący zestaw backendu obejmuje 135 pozytywnie zakończonych przypadków. Testy runtime brokera obejmują kolejnych 20 przypadków, a testy Python storage/migracji 47 przypadków.
- Osobne testy na tymczasowym PostgreSQL 17 sprawdziły reset hasła/TOTP, przepływ Entra/powiązania i wariant szkolnej poczty. Rozszerzony zestaw siedmiu fixture PostgreSQL oczekuje na powtórzenie w VM po ostatnich zmianach.
- TypeScript backendu i frontendu oraz produkcyjny build Vite przeszły.
- Production dependency audit npm dla obu aplikacji zwrócił 0 po aktualizacji locków.
- Testy przeglądarkowe fixture zakończyły 14 scenariuszy, a osobny Chromium potwierdził zachowanie cookie w sandbox iframe. To właśnie wykazało, że obecny Net2FTP nie ma bezpiecznego przepływu sesji; funkcja jest więc domyślnie i produkcyjnie zablokowana.
- Terminal projektu jest uruchamiany jako UID/GID 1000, bez dodatkowych capabilities kontenera projektu. Instalacja pakietów pozostaje wyłącznie w ograniczonym builderze.
- Archiwa nowych usuniętych projektów mają właściciela i osobny budżet konta; przekroczenie usuwa najstarszy archiwalny obraz tylko tego samego właściciela. Stare archiwa bez metadanych nie są automatycznie przypisywane ani usuwane.

## Przygotowanie Ubuntu Server i późniejszego przejścia na AlmaLinux

- Zmieniony priorytet: najpierw wspierany Ubuntu Server, następnie zachowanie osobnego wariantu AlmaLinux/Rocky 9. Docelowy serwer ma Ubuntu 26.04.1 LTS.
- Powyższy opis inwentaryzacji dotyczy stanu przed odbiorem z 2 grudnia. Bieżące działanie na serwerze jest opisane w sekcji „Odbiór na serwerze Ubuntu 26.04”.
- Nie można użyć serwera jako testowej czystej instalacji. Przed aktualizacją trzeba przygotować i zweryfikować kopię zapasową, zachować istniejące UUID, uprawnienia, domeny i klucze oraz sprawdzić rollback na oddzielnej VM.
- Dodano oddzielny instalator Ubuntu 24.04/26.04, profil AppArmor, reguły iptables `DOCKER-USER`, jednostki systemd, health check, Compose metrics wyłącznie na loopback i przewodnik [Ubuntu](docs/UBUNTU.md). Instalator odmawia pracy na hoście z istniejącymi danymi Dockera lub projektów.
- Lokalne testy `bash -n`, `bash tests/install-ubuntu.sh`, `git diff --check` i walidacja Compose z profilami `tunnel,telegram` oraz losowymi tymczasowymi wymaganymi zmiennymi przeszły. Potwierdzono AppArmor, `no-new-privileges` i porty wyłącznie loopback. Testy nie uruchamiały usług ani firewalla hosta.
- Wykonano odbiór Ubuntu Server 24.04 w jednorazowej VM z czystego obrazu cloud-init: pobranie podpisanego repozytorium Dockera i instalacja Docker Engine, weryfikacja Compose 2.40.3 SHA-256, przygotowanie systemd/AppArmor, budowa sześciu obrazów runtime, start platformy i `install-ubuntu.sh --check`.
- Wykryto i naprawiono w VM: brak katalogu nadrzędnego snapshotu, brak `CAP_NET_ADMIN` dla firewallu przy zbyt szerokim umieszczeniu go w storage brokerze, duplikat Compose `security_opt`, błędny HTTP endpoint w `--check` oraz wyścig backupu przy starcie po restarcie. Jednostka platformy czeka teraz na readiness Compose, a backup zależy od zakończenia startu platformy.
- W przerwanym teście migracji odkryto dwa kolejne problemy na czystym celu: brak host-auth SCRAM dla wewnętrznej podsieci PostgreSQL oraz healthcheck MariaDB zależny od pustego lokalnego pliku healthcheck. Compose jawnie konfiguruje SCRAM, a test InnoDB używa lokalnego gniazda MariaDB. Po utworzeniu świeżego wolumenu PostgreSQL stack osiągnął healthy, `install-ubuntu.sh --check` zwrócił wszystkie pięć usług `ok`, a `systemctl --failed` było puste.
- Backend administrował MariaDB przez root nad TCP. Zmieniono go na Unix-socket, współdzielony wyłącznie backendowi i DB; backup, restore i healthcheck używają tego gniazda, a root nie ma konta wildcard. Kopia teraz czeka na healthcheck backendu i odświeża konfigurację Caddy po wznowieniu usług.
- Najnowsza próba w Ubuntu VM potwierdziła wznowienie usług po przerwanym `fsfreeze`. VM zatrzymano przed zakończeniem testów miejsca i pełnego odtworzenia, gdy hostowi zabrakło miejsca na dysku podczas zapisu jednorazowego obrazu QEMU. Usunięto wyłącznie plik dysku tej disposable VM; obecny host odzyskał 11 GiB wolnego miejsca. Backup/restore nadal pozostaje niezaliczony.
- Ostatni roundtrip Ubuntu nie jest zaliczony: przerwano go przed weryfikacją odtworzonych rekordów, routingu HTTP i kluczy SFTP. Test backupu dziennego oraz weryfikacja manifestu migracyjnego przeszły; restore wymaga ponownego przebiegu na świeżym celu.
- Po dwóch restartach VM systemd uruchomił loop mount MariaDB przed Docker; `install-ubuntu.sh --check` zwrócił backend/postgres/mariadb/docker/storage `ok`, wszystkie siedem podstawowych kontenerów osiągnęło healthy i `systemctl --failed` był pusty.
- Ręcznie uruchomiono pełną dzienną kopię na czystej VM. Zawartość miała `.complete`, a wszystkie wpisy `SHA256SUMS` zweryfikowano.
- Nadal nie wykonano end-to-end backup/restore migawki migracyjnej z syntetycznymi projektami, próby izolacji ruchu z działającego kontenera projektu, Cloudflare Tunnel i rollback. Ubuntu 26.04 nie było testowane na VM. Obecnego serwera z danymi nie aktualizować przed tymi testami i zweryfikowanym pełnym migration roundtrip na staging.

## Próba AlmaLinux 9

- Na jednorazowej VM AlmaLinux 9.9 potwierdzono SELinux Enforcing, cgroups v2, podpisany Docker Compose 2.40.3, politykę SELinux, firewalld/nftables i uruchomienie siedmiu usług Compose ze zdrowym PostgreSQL, MariaDB, runtime i backendem.
- Test obrazu Net2FTP/SFTP potwierdził chroot, odrzucenie złego klucza, zapis pliku, read-only rootfs i brak zdarzeń OOM. Nie oznacza to dopuszczenia webowego Net2FTP.
- Pełny roundtrip v6 zakończył się powodzeniem. Zachował trzy projekty dwóch właścicieli, UUID, pliki, domeny, granty PostgreSQL/MariaDB, stan Entra, sekret plikowy i dwa niezależne zestawy kluczy SFTP; obcy klucz został odrzucony. Potwierdził też wznowienie po przerwanym `fsfreeze`, odmowę kopii bez rezerwy dysku, pełną kopię dzienną i odtworzenie na pustym celu.
- Wcześniejsze przebiegi ujawniły i doprowadziły do naprawy: błędnej nazwy volume kluczy, braku portu na bridge `Internal=true`, rekursji fixture `fsfreeze`, pseudobazy ext4 `#mysql50#lost+found` w dumpie MariaDB oraz zbyt wąskiej walidacji nowych markerów archiwum. Po poprawkach końcowy przebieg przeszedł na SELinux Enforcing.
- Ostatni pełny test integracyjny w tej VM przeszedł 25 scenariuszy integracyjnych z dwoma kontami użytkowników. Transfer 20 MiB osiągnął szczyt 338 MiB przy limicie backendu 384 MiB; kontener nie uruchomił się ponownie. Osobna próba sześciu równoczesnych logowań Argon2 i pobierania pliku również przeszła bez OOM i restartu.
- Исправление MariaDB backup/restore теперь экспортирует только tenant-схемы и повторно создаёт ограниченные учётные записи из зашифрованных записей PostgreSQL. Его TypeScript и unit-проверки проходят, но полный roundtrip после этого изменения ещё нужно повторить.

## W toku

Siedem fixture PostgreSQL, pełny roundtrip po ostatniej zmianie backup/restore MariaDB, restart VM po bieżącej rewizji, test prawdziwego UI oraz osobny odbiór Rocky Linux 9. Po ich zakończeniu trzeba wykonać skan obrazów i uzgodnić rozwiązanie twardej kwoty współdzielonej MariaDB.

## Granice bieżących wyników

Nowe logowanie pozostaje wyłączone w domyślnej konfiguracji. Nie wykonano logowania przez rzeczywisty tenant szkoły, ponieważ wymagane są zatwierdzenie administratora, konfiguracja claimów/grupy i nowy sekret aplikacji. Wartość sekretu przesłana w rozmowie wymaga wymiany i nie została zapisana w repozytorium.

Testowy PostgreSQL działał w tymczasowym katalogu i na prywatnym Unix-sokecie. Testy OIDC używały tymczasowych kluczy RSA i kontrolowanego dostawcy. Wyniki poprzednich wdrożeń zachowano w `docs/history/STATUS-before-production-ready.md`.

Nie sprawdzono jeszcze rzeczywistego adresu klienta i anty-spoofingu przez Cloudflare Tunnel. DNS i domena pozostały bez zmian; tunel jest wyłączony. Konto utworzone wyłącznie przez Entra nie ma jeszcze samoobsługowego usunięcia z ponownym uwierzytelnieniem Microsoft; do czasu wdrożenia wymaga audytowanej obsługi administracyjnej.

Projekt nie jest jeszcze gotowy do publicznego uruchomienia i wymaga dalszego odbioru P0/P1 z `ROADMAP.md`.

Pierwszy realny CI run47248660709: PHPHTTP/kernel UID/AppArmor/seccomp/cgroups passed, Rust odrzucił Isolation. Przyczyną jest wymaganie jawnego OomKillDisable=false zamiast obsługi null/unset na cgroups v2; opcja nie jest tam wspierana. Walidator odrzuca true, akceptuje unset/default; limity memory/swap i test kernela pozostają obowiązkowe. Dodano regresję i ograniczoną diagnostykę tego pola. Źródło: https://docs.docker.com/engine/containers/runmetrics/ . Dalszy realny test pozostaje wymagany; nie wyłączono joba.

## Private upload follow-up, 2026-12-14

241 local backend checks passed with bounded multipart staging and a route
change during form collection. See [upload limits](docs/RUNTIME_EXECUTABLE.md#multipart-in-the-private-php-lab).

## 2026-12-14 — Isolated PostgreSQL restore

From a trusted Compose directory, run `sudo bash scripts/restore-postgres-trial.sh`
with Docker access and the backup lock present. It verifies the SQL digest
from the latest completed daily snapshot (fails if the newest is incomplete).
It imports with ON_ERROR_STOP into a fresh, networkless PostgreSQL container
using the installed image and 128 MiB scratch tmpfs. The cluster restarts
before reporting counts. Larger snapshots require a separate sized lab.
Use only trusted, operator-controlled backups. The manifest is not a signature.

The trial passed twice on PostgreSQL 17 Alpine. Counts after restart matched
the snapshot (one account, three projects, zero tenant databases). No SQL
constraints were unvalidated. Alpine warned that system locales were unavailable.
The trial uses C locale and UTF-8. Locale-sensitive behavior remains untested.
All 13 manifest entries verified separately. The empty MariaDB marker matched
the registry. This does not exercise tenant SQL import, application roles,
project remounts, user login or complete platform recovery.

### SFTP backup identity

Verified all three detached Ed25519 host pairs from the daily snapshot with
OpenSSH. The snapshot had no active SFTP runtime records. Repeated the
private PostgreSQL import and restart successfully. Local discovery passed
180 Python tests including mismatched pairs, detached volumes and incomplete
first starts. A live SFTP client roundtrip on a restored host remains open.

### School quota profile preflight

The read-only planner accepted the server configuration and broker policy.
It produced 512 MiB per shared pool, five projects per account and 163840 MiB
overall in memory. Both input files remained byte-identical. PostgreSQL reported
three stable projects at the old 1200 MiB shared quota and no approved requests.
No application of this plan on the server has occurred.

The local inventory regression covers 300 distinct owners with 300 projects,
one changing pool and 299 unchanged pools. Configuration activation and reversal
passed with 153600 MiB committed in the model. Images are scaled to bytes and
host checks are mocked. This is not a storage or site load test.
Run `python3 -m unittest discover -s tests -p test_quota_config_activation.py`.

## 2026-12-15 — PHP gateway integration

The composed private gateway uses a dedicated PostgreSQL route role and
the Rust HTTP lease socket. The first hosted run woke PHP and refused
the panel hostname. Its final bridge assertion still expected nine
requests. The new wake makes ten. The exact count is updated.
Local backend tests passed 248 cases. See the [synthetic client pool
comparison](docs/RUNTIME_EXECUTABLE.md#client-pool-comparison-2026-12-15)
for overload results. Public routes have not been switched.
