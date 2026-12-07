# Composed runtime startup — 2026-12-04

Local environment: Arch Linux, i5-12450H; no local Docker daemon. These are functional tests, not target i5-4440/HDD capacity measurements. Backup of the starting commit: Git bundle pre-runtime-startup-f881690.bundle outside the repository. No server changes.

## Implementation

PreparedRuntime consumes VerifiedFleet, constructs pinned Bollard and BudgetedOperations with every running SFTP/net2ftp reservation, derives the same project/owner recovery set, and retains WriterLock. It exposes no control handle until complete RecoveryPlan success. PendingRecovery still needs explicit activation after independent session quiescence. Existing over-budget running containers remain accounted, not killed. Stopped companions cannot be started through this manager; companion changes require full inventory/admission coordination.

The caller must acquire the shared writer lock before discovery, independently disable legacy writers/restart policies and supply trustworthy deployment/DB policy. This composition does not implement that operator handoff, the trusted policy collector or the production executable.

## Tests

- Four composed Unix-socket fake-Docker tests: running SFTP consumes CPU and denies PHP without a start POST; identical PHP fits without the companion and can stop/restart after release; wrong persistent owner fails before Docker and releases writer; manual-stop intent survives startup without automatic mutation/wake.
- Two scheduler tests: classified failures shared by joined callers, owner conflict, no duplicate work, fresh retries; legacy unit-error contract retained.
- Initial composed test exposed ResourceDenied being collapsed to OperationFailed. Fixed scheduler/controller propagation rather than loosening the new assertion. Existing budget-control regression now requires the more precise ResourceDenied; all stop/retry checks remain.
- `CARGO_INCREMENTAL=0 cargo test --manifest-path rust/Cargo.toml --workspace`:198 passed,1 explicitly ignored real Docker opt-in.
- `cargo fmt --manifest-path rust/Cargo.toml --all --check` and `CARGO_INCREMENTAL=0 cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings`: passed.
- Shared fleet fixture extraction retains all five existing graph tests.

Disposable GitHub Docker lab additionally exercises PreparedRuntime -> recovery -> manual stop -> explicit enable -> queued start with actual Linux PSI/cgroup observations. It waits at most60s for recent build pressure to subside and never changes the512MiB system reserve,1.0load/CPU or10%PSI thresholds. Success still requires the real start and hardened PHP profile; temporary admission denial alone does not pass. Lab identity/desired-state source is a fixture; PostgreSQL persistence is tested in a separate CI job. CI result is recorded below.

## Outstanding

No production writer activation, surviving real HTTP/SFTP/terminal leases, public gateway wake integration, full300-site load/60-minute/soak/crash test or backup/restore acceptance. A synthetic Unix socket test is not kernel isolation proof. Real Docker CI is one environment, not physical server capacity.

## CI confirmation

Code commit `fa1cba80fb2e7232e4803f4e82ffe280d74ff623`: [run47319556955](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47319556955) completed successfully, all16 jobs. Real Docker job144995213507 ran the opt-in test (1passed,0ignored;10.85s for the complete multi-step Rust test, not a cold-start benchmark). The shell verified PHP HTTP, unprivileged process, AppArmor, seccomp and effective cgroups v2 limits both before and after the composed controller test. Browser, real PostgreSQL, dependency audit and workspace checks passed.

Rollback of this library-only change is code rollback to `f881690`; no database migration or production configuration change was introduced. The new path is not enabled by the existing read-only executable. Deploying a privileged writer still requires the separate handoff and session-restoration work described above.
