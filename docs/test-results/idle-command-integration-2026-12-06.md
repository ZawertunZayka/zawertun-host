# Idle supervisor / durable-command integration — 2026-12-06

Local Arch Linux / i5-12450H; no local Docker or PostgreSQL daemon. No production changes. Starting code f051d0a was backed up in pre-idle-command-fence-f051d0a.bundle outside the repository. This is functional validation, not a capacity measurement for i5-4440/HDD.

## Confirmed failure and correction

A regression first fenced two running projects: one idle, one manually stopped with its SFTP lease now drained. The old supervisor reported2eligible/2stopped and invoked runtime stops despite the command fence. The regression expected0eligible/0stopped and failed. The correction checks the fence at candidate selection and again when a worker accepts a transition, atomically under the intent gate. The manual command owning the fence may still apply its own explicit stop. Accepted background operations are allowed to finish; no resource reservation is released merely because a fence appeared later.

CommandFenced is a distinct error counted as deferred. Other Busy/runtime failures keep their existing failure reporting. A failed candidate is not presented as a successful stop.

## Sealed supervisor construction

DurableCommands.idle_supervisor derives the same project/owner registry, sorts by project UUID and gives out one supervisor per recovered coordinator, including all coordinator clones. Invalid configuration does not consume that right. Creating it starts no task; the trusted startup owner still calls run with its shutdown channel. The API returns no raw manual-controller clone. A dropped/shut-down supervisor is replaced through full manager recovery, not by creating another loop over potentially changed state. The production executable still does not activate this path.

## Verification

- `CARGO_INCREMENTAL=0 cargo test --manifest-path rust/Cargo.toml --workspace`:214 passed,1explicitly ignored real Docker opt-in. Ordinary PostgreSQL fixture functions without their explicit environment are not real DB evidence.
- `cargo fmt --manifest-path rust/Cargo.toml --all --check`: passed.
- `CARGO_INCREMENTAL=0 cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings`: passed.
-6 new regressions: fenced idle/manual drain; worker waiting for the operation mutex rechecks a later fence (both stop paths); a stop already accepted before fencing completes; attached supervisor drains a released SFTP session; uncertain enable prevents background manual drain; one attach across clones and invalid-config retry.
- Idle tests use an explicit future std::Instant in private test helpers; they do not represent600s wall-clock or60-minute soak testing. Public idle timeout remains600s with the existing validated supervisor configuration.

Real PostgreSQL and Docker CI passed for the final code; see confirmation below. The new race/attachment tests use controlled runtime/source fixtures, not a full-stack kernel crash experiment.

## Remaining gates / rollback

No privileged executable activation, sole legacy/Docker writer handoff, live gateway/SFTP/terminal leases or300-site acceptance is claimed. Independent DB/runtime quiescence is still required before resetting an uncertain project's registry. No schema migration was added. Library-only rollback to f051d0a leaves existing data unchanged; reverting an activated live writer would require separately validated maintenance/handoff/backup procedures.

## CI confirmation

Code commit `f9e32126ab3cac623c6b38877ff29278c1b723c3`: [run47663352675](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47663352675) completed successfully, all16 jobs. Rust workspace, real PostgreSQL desired-state/command/recovery fixtures, existing real Docker composed startup/PSI/cgroups stop-start regression, browser-interface, backend/frontend checks, dependency audits and PostgreSQL API fixtures passed. The new idle-fence and attachment cases are controlled functional tests; the Docker job is regression coverage rather than a full-stack idle/crash/300-site acceptance experiment.
