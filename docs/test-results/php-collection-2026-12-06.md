# PHP collection and launch-policy component checks — 2026-12-06

## Scope

Source baseline: f249b23; launch policy eb14735; SQLx snapshot dd3dee3.
Local machine is the development workstation, not the physical i5-4440 server.
No production changes, Docker daemon, PostgreSQL service, full-stack benchmark,
300-user run or capacity claim. This change has no data migration or writer activation.

## Focused local results

- runtime-store library: 5 passed.
- PHP profile: 15 passed; fleet profile: 5 passed; startup: 4 passed.
- New PHP snapshot audit: 7 passed, including actual executable rejection of
  missing/invalid private configuration without credential output.
- Actual Docker test compiles; its explicit ignore locally means **not executed**.
- Existing PostgreSQL integration fixture extended and compiles; without its
  disposable socket environment a local test return is **not a real PG pass**.
- Formatting and focused Clippy are checked; existing automated CI remains enabled.

Reproduce focused tests from the repository root:

```sh
CARGO_INCREMENTAL=0 cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-store --lib
CARGO_INCREMENTAL=0 cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector --test php_profile --test fleet_profile --test startup --test php_audit
```

The existing rust-postgres-integration CI job executes the real snapshot fixture.
The existing rust-docker-adoption job executes the real Docker PHP profile with
independent approved image defaults and explicit HOME/PS1 overrides. Neither job
currently executes the entire new positive --audit-php CLI against both services.
That combined acceptance remains required before enabling a writer.

## Deferred acceptance

Whole-fleet PHP/SFTP/net2ftp policy and host attestation, exclusive writer handoff,
restart recovery and every active-session lease, full-stack workload and long soak,
HDD and target OS isolation tests remain open. No safety assertion or existing test
has been removed to shorten development time. Long performance runs are deferred.
