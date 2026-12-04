# Staged runtime recovery — 2026-12-04

## Implemented

RecoveryPlan consumes trusted complete PHP owner/project inventory (maximum10000) and a bounded paginated RecoverySource. The IntentStore implementation reads actual SQLx recovery pages. Page sizes1..500, query/inspect deadlines up to30s and total deadline up to300s are validated. Rows must be ordered/unique, identities and intent versions valid, and the complete source must exactly match inventory. All source pages are checked before Docker reads.

Afterward the private controller registers effective desired state and reconciles every runtime. No start, stop or PostgreSQL mutation is issued. Blocked accounts are locally manual-stopped without changing stored desired intent; after unban a trusted coordinator must reload and explicitly enable through fresh authorization. Unknown/orphaned resources, missing intent, drift or any failure refuse the full startup instead of silently forgetting resources. Quarantine/orphan cleanup is still a separate prerequisite.

Successful recovery returns PendingRecovery with a private controller, no Deref/Clone/accessor. The explicit activate_after_quiescence gate must only be called after independently verifying old HTTP/SFTP/terminal/file/build operations are drained/disabled and resource reconciliation is complete. A manager-only crash is not a full host reboot: existing leases are not magically reconstructed. This type gate is not proof of kernel/session quiescence.

## Verification

11 new fake-source/fake-runtime tests cover complete/partial pages, matching identities, cursor/owner/version/size failures, blocked accounts, manual versus sleeping state, source and inspect errors, deadlines, cancellation and WriterLock ownership during loading/pending state and release after failure. Combined local Rust workspace:169 passed,0failed,1ignored opt-in Docker test; fmt/Clippy-Dwarnings passed. Existing PostgreSQL test now also exercises actual recovery paging for manual stop, blocked accounts preserving persistent intent, and drift rejection before Docker inspection. Local cargo without explicit database environment skips that real database body; CI rust-postgres-integration is required evidence.

```sh
cd rust
cargo test --locked -p zawertun-runtime-inspector --test recovery
cargo test --locked --workspace
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
# Explicit disposable database only:
# POSTGRES_BIN_DIR=/path/to/postgres/bin ../tests/runtime-store-postgres.sh
```

Local tests use another CPU and fake Docker; no target HDD/load/crash/300-site claim. Full container discovery, security attestation, companion accounting, exclusive legacy-writer handoff, durable command coordination, real session leases and executable activation remain required. No production service/data changes were made.
