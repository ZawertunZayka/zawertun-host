# Capacity 300: code-backed findings, 12 December 2026

## Updated user decision: 512 MiB per account

The later user instruction replaces the 1200-MiB target with **512 MiB shared
across up to two projects** (updated 16 December). Three hundred account pools require 153600 MiB
= 150 GiB. The latest user decision sets the default global budget to **163840 MiB =
160 GiB**, leaving 10 GiB inside that logical budget after 300 new pools.
Existing explicit 120-GiB policies remain unchanged until operator update;
physical disk free-space and backup budgets still require independent checks.
The calculations below involving 1200 MiB describe the previous policy and
explain the original bottleneck; they are not the new quota target.

Changing defaults does not resize existing ext4 images or override explicit
installation settings. Existing manifests retain their real quota. Never edit
quota_mib or truncate live images: quota mismatch remains a migration error.
Existing accounts need backup, verified offline recreation/migration, restore
verification and rollback before their physical quota can become 512 MiB.
Do not advertise a new hard limit on an unchanged 1200-MiB filesystem.


Scope: read-only local review of `rust-core` at `d0a41b2`, existing code and recorded experiments. No SSH, production mutations, new benchmark, or capacity certification. Target: 300 accounts, 200 static and 100 hosted PHP sites, up to 30 active PHP environments, i5-4440 / 13 GiB / HDD 500 GB. Later user policy permits five projects sharing 1200 MiB per account; this differs from the earlier one-project/500-MiB proposal.

## Current 512-MiB budget: backup and migration overlap

Three hundred512-MiB pools are150GiB. Live pools plus one uncompressed full
account-image copy are approximately300GiB, before databases, OS, OCI images,
archives, staging, backup metadata and safety reserve. This is a conservative
size calculation, not measured backup duration or guaranteed disk fit. It is
materially smaller than the historical1200-MiB calculation below. Same-disk
backup remains vulnerable to disk/server loss; verified offsite storage is still
required for disaster recovery.

Retaining all300 old1200-MiB pools alongside300 new512-MiB pools would require
501.5625GiB before other data, exceeding a marketed500-GB disk. A future migrator
must preflight actual source, staging, retained rollback and backup space at each
step and keep failed/incomplete migrations fenced. Never delete the last verified
source automatically to make a batch fit. This matters when planning large
existing installations, not only the current small production account set.

## P0: physical storage and backup before admission expansion

* `scripts/storage.py` fixes active storage at 122880 MiB and free-host reserve at 5120 MiB. `scripts/shared_account_storage.py` already accepts both as constructor parameters and physically preallocates each account pool. At 1200 MiB/account the active cap permits **102 complete pools**, not 300. Three hundred pools need **360000 MiB = 351.5625 GiB**, before databases, Docker images, OS, archives and backups. Account creation is lazy, so 300 registered users alone does not mean 300 backed accounts.
* `PLATFORM_STORAGE_MB` and `HOST_DISK_RESERVE_MB` have no competing names in this revision. A small root-only policy extension can reuse existing constructor inputs, keeping defaults and fallocate/free-space checks. Report authoritative limits through host-usage; do not make a client-supplied field authoritative. Raising the cap is an operator capacity decision, not an optimization.
* A marketed 500-GB disk is about 465.66 GiB. Live default pools alone leave about 114.10 GiB before everything else. One worst-case full local backup of 351.56 GiB plus the live pools cannot fit. Compression is data-dependent and cannot be reserved as guaranteed savings.
* `scripts/backup.sh` creates full compressed artifacts, freezes pools and stops relevant services; optional Restic uploads the staged snapshot. This is not a direct incremental live-pool backup. Before hundreds of pools, measure backup outage/duration/I/O and provision independently verified offsite capacity; do not count same-HDD copies as disaster protection. Do not remove the last good snapshot to make admission fit.
* `scripts/storage.py` creates the shared MariaDB loop at **4096 MiB**. One hundred databases each using a nominal 100 MiB require **10000 MiB = 9.765625 GiB** before shared engine overhead. Tenant grants (`routes.ts`, `restoreRuntime.ts`) impose connection/query-count limits but no hard per-schema byte quota was found. Periodic INFORMATION_SCHEMA measurement would remain a soft policy. Do not advertise hard 100-MiB isolation without an enforceable design.

## P1: finish the existing runtime, do not replace isolation again

The existing Rust components already provide Bollard transport, durable PostgreSQL intent/CAS, atomic reservations, recovery/crash fences, owner-fair bounded scheduling, and protected activity leases. The disposable executable exercises real Docker/PostgreSQL and idle supervision; `docs/RUNTIME_EXECUTABLE.md` documents the remaining handoff gates. Production still uses the Node writer. The useful next architectural work is a complete trusted gateway HTTP lease plus SFTP/terminal/background consumers and supervised single-writer handoff, not another runtime or PHP interpreter.

`runtime_exercise.rs` currently constructs a disposable ledger for one project with 512 MiB reserve and 100% CPU budget. That fixture must not become production defaults. `resource-policy/src/reservations.rs` sums real approved container CPU ceilings and compares them against effective cgroup capacity times explicit overcommit. On 4 CPUs, at 100%, 250-millicpu reservations permit at most **16 PHP containers before companions**. Thirty ceilings sum to 7500 millicpu (187.5% of four cores), and memory ceilings sum to **3840 MiB = 3.75 GiB**. CPU ceilings are not measured demand or guaranteed throughput. A configurable, explicitly tested aggregate policy plus PSI/load admission is needed to permit 30 safely; do not silently relax the ledger.

Companion SFTP/net2ftp processes and infrastructure must remain in the inventory/budget. Idle stop must require all activity leases completed; manual stopped intent must never wake on HTTP. Confirm Docker stop before releasing reservations. Finish crash recovery and cancellation tests before production writer handoff.

## P1: static path and measured 503

`routes.ts` queries project plus owner-block status for **every** `/_public/:id/*` file request. This is a primary-key join, not an established slow scan, but asset fan-out makes database round trips proportional to file requests. `staticDelivery.ts` intentionally returns `Cache-Control: no-cache`; `staticTransport.ts` uses a fixed trusted Unix socket and rejects Rust account mode until shared-reader acceptance. Preserve these security gates.

A bounded authorization/route cache could remove this fan-out only after defining invalidation for stop/delete/ban/domain/ownership mutations across every writer. A TTL alone serves revoked sites during its window. Begin by instrumenting SQL count and wall time per page before implementing a cache. Trusted root binding auto-reload is a separate problem: it does not replace project/owner authorization invalidation.

The existing `docs/test-results/static-queue-matrix-2026-12-02.md` already investigates the earlier 503s: queue-full counters rose, wait-timeout counters stayed zero. At 300 clients, repeated 8-worker/64-queue runs still produced 0–48 failures, and 8/128 produced 0–40. Keep-alive reduced connection creation but worsened synchronized burst rejection in that tmpfs experiment. Do not remove backpressure, claim a solved issue from a zero-error run, or blanket-enable keep-alive. Re-run the same all-response-latency matrix on loop/ext4 and the full stack before selecting limits for HDD.

## Existing optimizations to retain

* `apps/backend/src/db.ts`: PostgreSQL pool 8, MariaDB pool 4; no demonstrated need for PgBouncer or another daemon.
* `docker-compose.yml`: PostgreSQL 64-MiB shared buffers / 40 connections / 256-MiB limit; MariaDB 96-MiB buffer pool / 50 connections / 384-MiB limit. These are configuration ceilings, not measured safe production RSS. Measure OOM and query concurrency before reducing them.
* `projectDiskUsage.ts`: account usage already coalesced within an authorized request; no unsafe shared cross-request cache. Improve admin fleet aggregation separately if traces establish repeated root usage work.
* Static projects already need no per-project runtime. Shared account pools already reduce mount/image count compared with five individual project filesystems. PHP-FPM tuning should reuse `docker/php/pool.conf`; replacing containers with bare FPM pools would weaken hostile-code isolation.
* Existing GitHub tests cover real loop/ext4, ENOSPC, remount, migration/rollback, backup extraction and shared Rust binding isolation. They do not prove 300 default-sized pools fit or full-stack throughput.

## Safe next experiment and acceptance

Use a disposable VM, not production, with effective cgroups verified at 4 CPUs, 13 GiB, swap disabled or explicitly reported. Report actual CPU, filesystem, backing disk and I/O controller. Four logical cores on a newer CPU are not an i5-4440; tmpfs is not HDD. Do not drop host caches or throttle the production disk.

Extend the existing `tests/php-300-load.mjs` rather than duplicate its guarded fixture/cleanup machinery: it currently creates 300 PHP projects, so it is not the requested 200-static/100-PHP workload. Add explicit workload composition and an independently bounded active-wave parameter; retain physical quotas, queue limits and rejection accounting. Smaller disposable quotas validate concurrency only, not the default 351.56-GiB disk promise.

Run 10/30/50/100/300-client steps with synchronized and staggered arrivals, both warmed and independently prepared cold storage; then at least 60 minutes and a longer soak. Include realistic multi-asset pages and PHP database work, not only a 1-KiB file. Record successful and failed request latencies, p50/p95/p99, queue causes, RPS, per-service RSS/high-water/OOM, cgroup memory/CPU/PSI/I/O, wake times, and open descriptors. Include concurrent SFTP/terminal writes, user stop vs sleep, mass wake, cancellations, daemon crash/recovery and restore with hash verification. Verify post-cleanup no fixture accounts, mounts, containers, reservations or sockets remain. Acceptance target remains 99.9% success under the defined school workload, no OOM or unbounded memory; not a current claim.

## Smallest useful next changes

1. Root-only configurable physical storage budget/reserve with unchanged defaults and tests of trusted policy parsing and host-usage consistency. This exposes the real bottleneck without pretending to solve disk capacity.
2. After current shared-binding watcher work, add bounded full-stack instrumentation of public asset SQL/Unix-file latency and queue failures. No new framework or cache yet.
3. Extend the existing guarded load fixture for 200-static/100-PHP and active waves. Keep production off limits; publish actual blockers if no sufficiently large disposable disk exists.

No new runtime, quota filesystem migration, dependency or production tuning is justified by this review alone. Offsite backup, usable disk budget, full runtime handoff/activity integration and full-stack measurements remain release gates.
