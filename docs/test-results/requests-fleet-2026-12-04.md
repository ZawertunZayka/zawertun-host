# Project requests and runtime fleet — 2026-12-04

Environment: local Arch Linux, i5-12450H, no Docker daemon. These are functional tests, not i5-4440 throughput or full-stack capacity results. No production writes.

## Reproduction and results

- `CARGO_INCREMENTAL=0 cargo test --manifest-path rust/Cargo.toml --workspace`:192 passed,1 explicitly ignored disposable Docker lab.
- `cargo fmt --manifest-path rust/Cargo.toml --all --check` and `CARGO_INCREMENTAL=0 cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings`: passed.
- Backend `npm run check`, `npm test`: passed,148 tests.
- PostgreSQL17.12 built in a private temporary directory; Unix socket only, disposable DB. `node --import tsx --test test/projectRequests.postgres.ts test/projectCapacity.postgres.ts`:2 suites passed with independent connection pools. CI runs both fixtures separately with an explicit disposable-database guard.
- Frontend `npm run typecheck`: passed; production build and Monaco output verifier passed during this implementation batch.
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm test` in tests/browser:14 existing checks and4 request workflows passed. Browser APIs are test fixtures; backend correctness is separately exercised against real PostgreSQL.

## Coverage and limits

Requests: authorization/IDOR, validation, duplicate replay, bounded spam/pagination, notifications, concurrent approvals and consumption, expiry, cancellation, reduced quotas, broker failure and failed provisioning retry. Approval does not increase physical or individual quotas. A full account can remain waiting until an administrator safely changes its quota.

Runtime:8 discovery,10 companion and5 fleet tests. Discovery rechecks identities/state/reference metadata, deadlines and limits. Fleet validates exact referenced resources, owners, immutable IDs, topology and independent key volume data. The opt-in GitHub Docker test now obtains profiles through discovery plus fleet verification before real stop/start; its CI result must be checked separately.

Outstanding: sole Docker writer handoff/executable, surviving session leases, full net2ftp real-kernel graph, unreferenced orphan collection, route/gateway wake integration,300 sites and60-minute/soak workloads, cold HDD/cache comparisons and full restore acceptance. No300-site claim follows from these tests.

## Published CI result

Commit `de964ab1ad040ccfa808b02c62726ca9a6f5dd8e`: [run47318129317](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47318129317) completed successfully. All16 jobs passed, including browser-interface (Ubuntu24.04), real Docker fleet discovery/verification and PHP stop/start, Rust/PostgreSQL recovery, nine PostgreSQL API fixtures, dependency audits and build/checks. GitHub-hosted Docker measurements are not a physical i5-4440/HDD capacity test.
