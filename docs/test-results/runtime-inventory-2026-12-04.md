# Docker resource profiles — 2026-12-04

## Scope

Local correctness tests on a development laptop, not target i5-4440, no 4 CPU/13 GiB constraints and no physical HDD measurement. No production host access.

`inventory::verify_resource_profile` consumes trusted PostgreSQL identities/policy ceilings and a Docker inspect response. It validates exact canonical labels/name, non-nil identities, full immutable lower-case64hex ID, positive memory/CPU/PID limits, no additional swap, ceilings and definite running/created/exited state. Fractional milliCPU rounds upward. Profiles use actual configured limits, preserving older explicitly sized containers.

Six tests cover valid projection, rounding including signed64 maximum, malformed/short IDs, ownership drift, nil identity, undefined/unlimited/negative/over-policy resource fields, inconsistent/paused/restarting/dead states and invalid policy. All passed, as did full workspace cargo test, fmt and Clippy -D warnings.

## Reproduce

```sh
cd rust
cargo fmt --all --check
cargo test --locked -p zawertun-runtime-inspector --test inventory
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
```

## Not an activation gate

This profile is not proof of safe Docker configuration. Complete inventory discovery, companion ownership/accounting, mounts, networks, capabilities, security options, effective cgroups, autonomous restart policies, exclusive writer handoff and crash recovery still require verification. A synthetic inspect response is not a real Docker or isolation test. No capacity, RPS, latency or memory-footprint claim follows from these tests.

## Pinned Bollard protocol

Four additional tests use a disposable Axum Unix socket as a fake Docker API and real Bollard client. They assert exact inspect/start/stop full-ID paths, zero Docker calls for unknown projects/foreign owners, rejected returned ID/name/label/state drift, and invalid/duplicate/oversized startup registries. No name-based mutation path remains in BollardOperations. Run `cargo test --locked -p zawertun-runtime-inspector --test pinned_operations`. These tests do not validate Docker daemon behavior, kernel isolation or resource enforcement.
