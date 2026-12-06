# Durable runtime commands — 2026-12-06

Local environment: Arch Linux, i5-12450H; no local Docker or PostgreSQL binaries available in the resumed6December session. No production changes. Starting code c8d4bfc was backed up in pre-durable-commands-c8d4bfc.bundle outside the repository. This is functional validation, not a capacity/performance measurement for i5-4440/HDD.

## Implementation

DurableCommands derives the owner/identity registry from a recovered controller; Unknown or already-fenced registries are rejected. An optional PendingRecovery activation path consumes the raw controller directly into this boundary after independently established session quiescence. No public HTTP endpoint or production activation is added.

Manual commands use existing IntentStore PostgreSQL compare-and-set, legacy status compatibility and transactional audit. Actor authorization is still the trusted backend's responsibility. A successful enable only enables future wake; it does not start Docker. Stop preserves live HTTP/SFTP/terminal/background leases and reports Draining when applicable. Existing bounded idle supervisor completes the drain without overriding newer enable.

One accepted command/project,32 globally by default. Busy commands do not persist anything. Owned tasks retain slots/controller/writer through caller cancellation or wait timeout. Persistence timeout, DB ambiguity, missing intent/project, drift or invalid responses leave the project closed to commands/wakes/leases. Local application failure also remains closed. Stale CAS and account rejection are expected noncommitting errors and permit a fresh command. This is CAS-based coordination, not a durable job queue or an exactly-once API. Read current intent after a lost response; do not blindly repeat an old version.

## Race regression

A deterministic fake-runtime test held one scheduler worker, queued another site's wake, and blocked a manual-stop CAS. Before correction the old queued wake returned Ok and started that site while persistence was pending. The new pre-CAS fence advances the admission epoch and blocks fresh wake/lease admission. After correction the exact test rejects that old wake and invokes no second Docker start. Existing accepted mutations and leases are not cancelled. A safe CAS rejection/success releases the fence; ambiguous outcomes retain it until independent full recovery.

## Local verification

- `CARGO_INCREMENTAL=0 cargo test --manifest-path rust/Cargo.toml --workspace`:208 passed;1explicitly ignored real Docker opt-in. PostgreSQL fixture functions in ordinary cargo test require explicit disposable-runner environment; they are not real DB evidence in this invocation.
- `cargo fmt --manifest-path rust/Cargo.toml --all --check`: passed.
- `CARGO_INCREMENTAL=0 cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings`: passed.
-10 command tests cover CAS ordering, active SFTP drain, cancelled caller, global/per-project admission bounds, client wait timeout, DB timeout/transport error, drift/deletion, wrong source identity, panic, local runtime failure, IDOR, stale/account rejection, unreconciled registry and queued wake fencing. Fake runtime/source tests are not Docker kernel or full server crash tests.

## Real PostgreSQL verification

`tests/runtime-store-postgres.sh` creates a Unix-socket-only disposable PostgreSQL database and runs actual SQLx fixtures. The runtime-manager fixture now activates the guarded command surface after recovery; it verifies durable enable/stop, rejection of stale CAS, exactly two audit rows for two changes and no audit for the rejected stale command, then reconstructs a new controller and verifies that manual stop still forbids wake. No physical Docker mutations occur in this PostgreSQL fixture. The final fenced code passed the real disposable PostgreSQL CI job; see confirmation below.

## Remaining gates / rollback

The production executable remains read-only. Independent trusted policy collection, sole legacy/Docker writer handoff, real gateway/SFTP/terminal leases and persistent command transport are unfinished. After an uncertain DB commit, verify old queries/transactions and runtime operations are quiescent before full recovery; restarting blindly does not establish that fact. No300-site, soak or backup/restore acceptance follows from this work.

This change adds no DB migration. Library-only code rollback to c8d4bfc does not touch existing data. It is not a procedure for reverting a live privileged-writer deployment; that still needs maintenance, verified backup and separately validated handoff/rollback.

## CI confirmation

Code commit `2b7b7e0499e00271c5e71acbfe0de288e665bf09`: [run47662582789](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47662582789) completed successfully, all16 jobs. Real SQLx/PostgreSQL job146123244190 ran both fixtures (1passed each,0ignored), including the new guarded activation/CAS/audit/recovery assertions. Real Docker job146123244257 passed the existing composed startup/PSI/cgroup/stop-start test. That Docker job is regression coverage; the new command failure cases use controlled fake runtime operations and are not a full-stack crash test. Browser-interface, backend/frontend checks, dependency audits and all PostgreSQL API fixtures passed. No target-hardware or300-site capacity claim follows.
