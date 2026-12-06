# Native SFTP policy persistence component verification

Revision: pending commit on rust-core. No production operations.

Local development host: Arch Linux / i5-12450H; no Docker daemon or PostgreSQL. Backend 162 tests and broker 23 tests passed, TypeScript backend/frontend passed. Guarded Docker fixture refuses execution outside explicitly opted-in GitHub-hosted CI (exit64); this is not a successful Docker test. Rust unchanged from verified 8ca3564 baseline.

CI adds a real PostgreSQL fixture (independent pools, contention, stale generation, owner/port drift, revocation during provisioning, transactional rollback, bounded lock timeout). Real disposable Docker fixture exercises the actual Node broker, PostgreSQL policy store and SFTP workflow, strict pinned SSH host key, 64KiB upload/download, chroot denial, rejected foreign/old key, key rotation and preserved files/host key/port through stopped reconstruction. PostgreSQL uses tmpfs; no HDD or full-stack performance conclusion is valid.

Reproduce only on disposable GitHub-hosted CI: ZAWERTUN_DISPOSABLE_DOCKER_TESTS=1 bash scripts/test-native-sftp.sh. Never point it at production. Pending/uncertain rows require independent operator investigation; no expiry-based takeover is implemented. Rollback before enabling Rust remains the existing Node broker; this additive private table must not be dropped on rollback. Older code will not maintain its records, so re-enabling requires independent reconciliation. Full migration restore with blocked owners still needs a separate regression/fix in its legacy resume path.

First CI47672944151: PostgreSQL fixture passed; Docker SSH fixture failed before provisioning on its strict /opt ancestry assertion. GitHub-hosted /opt needs explicit hardening in the disposable VM; checks remain strict. Real SSH test has not yet passed. Added lifecycle recheck for a project stopped during start and known account-rejection cleanup coverage. CI retry pending. Runtime executable remains read-only. This component is a prerequisite, not a release or capacity acceptance.
