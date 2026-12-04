# Idle supervisor — 2026-12-04

Base cf1ab81 plus supervisor patch, rust-core. Local development laptop, fake container operations and virtual Tokio time; no target i5-4440/HDD test, no production access.

## Implementation

An optional library supervisor consumes trusted immutable PHP owner/project inventory, bounded to10000 unique non-nil projects. It scans round-robin batches1..64 in one owned loop. Defaults: interval30s, batch32, idle600s, stop wait30s. Trusted idle settings60..86400s, interval1..300s, stop-wait1..30s. Production clock is monotonic stdInstant; synthetic future clock is private to tests. No new runtime dependency was added; Tokio test-util is a development feature.

Lifecycle advisory readiness filters inactive/manual/unknown/leased/recent projects without Docker. The controller checks again under its operation/lifecycle locks; a new lease/activity can prevent stop after the advisory check. A timeout only drops the caller's wait; admitted tasks retain worker/writer and existing budget semantics until actual completion. Shutdown stops scanning, including a closed channel, without cancelling accepted mutations. MissedTickBehavior::Skip prevents catch-up bursts. Cursor advances before waits, preserving future scan progress. Reports/tracing expose aggregate examined/eligible/stopped/failed/timed_out counts.

## Tests

10 deterministic tests cover bounded round-robin batches, no extra Docker for filtered projects, all four lease types, advisory-check race, default600-second threshold, slow stop timeout and next-project progress, no duplicate in-flight stop, interval/shutdown, missed ticks, initial true/closed shutdown channel and WriterLock held until detached stop completion. Existing18 controller regressions remain enabled.

```sh
cd rust
cargo test --locked -p zawertun-runtime-inspector supervisor::tests
cargo test --locked --workspace
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
```

Full local workspace result: **154 passed, 0 failed**; fmt and Clippy with `-D warnings` passed. PostgreSQL cases still require the explicit disposable database runner/CI; this local cargo result alone is not a new real-database test.

## Limits

This task is not started by the executable or production services. No Docker/kernel/LSM/crash-recovery claim follows from fake operations. Full security inventory, sole-owner handoff, durable coordination and real gateway/SFTP/terminal/write/build leases remain mandatory. New projects require controlled refresh of the trusted immutable inventory; the supervisor does not discover them.

The idle threshold is not an exact stop deadline: allow a full scan cycle `ceil(N/batch)×interval`, plus bounded stop waits. Sequential scans trade immediate bulk shutdown for bounded work. Failed/uncertain operations are not force-reconciled, and reservations are never released on timeout alone.

Manual-stop draining is now retried by the supervisor after leases drain. It does not reassert desired state: a newer enable makes a stale drain fail closed before mutation. An enable queued behind an already admitted stop remains effective after completion. Manual-stopped projects are never auto-enabled/woken. Three new regressions cover all four lease types, stale drain versus enable, and timeout with queued enable. The durable PostgreSQL command coordinator and real lease registration are still required; this is not complete desired-state convergence.
