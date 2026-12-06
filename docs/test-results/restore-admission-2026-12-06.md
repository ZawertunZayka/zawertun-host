# Restored runtime admission

Base43b15f6. No production operations. Local Arch/i5-12450H:164backend tests and TypeScript passed; no local PostgreSQL or Docker daemon. Added an explicitly disposable PostgreSQL CI fixture; result pending.

Actual restoreRuntime calls resumeRestoredRuntime for app and nativeSFTP, preserving app-before-SFTP order and broker memory admission. A fresh locked owner/project check rejects owner/type/mode/lifecycle drift and skips disabled/currently banned/manual-stopped projects. Expired bans do not block. No public registration/auth/quotas/data schema changed. Previously stopped snapshot runtimes stay stopped. Error messages discard raw PostgreSQL/Docker details.

Fixture checks permitted startup, blocked/expired/permanent bans, manual stop, owner/type/mode drift, sanitized start failure, competing account update lock contention, lock timeout without dispatch and successful retry after release. This is a real PostgreSQL policy component test with controlled start callback, not a Docker backup/restore roundtrip.

Exclusive operator restore only: keep application writers in maintenance throughout. idle_in_transaction_session_timeout is explicitly disabled within the short-lived restore transaction so it cannot silently release authorization locks while an accepted callback is pending; query/lock timeouts remain5s/3s. Global PostgreSQL transaction_timeout, connection loss, process kill or uncertain broker result can still invalidate coordination and require independent whole-owned-fleet reconciliation. Rollback/cleanup is best effort, and starts still use existing canonical names; immutable-ID restore pinning and full backup/restore/rollback acceptance remain open. No safe writer handoff or300-site claim follows.

Reproduce: existing CI postgres-integration matrix restoreAdmission with ZAWERTUN_DISPOSABLE_TEST_DB=true, then node --import tsx --test test/restoreAdmission.postgres.ts from apps/backend using a disposable PostgreSQL. Never use a production database. Rollback deploys the previous image without schema rollback, but returns the weaker legacy resume behavior; keep restore disabled until reconciled.

The actual Caddy configuration source now joins current users and excludes disabled/currently banned owners before generating Docker/static/direct-PHP routes. The PostgreSQL fixture tests route absence for disabled/permanent/future bans and reappearance for expired bans. This applies on the existing validated reload; it does not claim immediate invalidation of an already deployed Caddyfile or a new cache protocol.
