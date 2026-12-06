# Shared Node/Rust writer prerequisite — 2026-12-06

Local Arch Linux / i5-12450H; no local Docker daemon. Source backup: pre-shared-writer-38ee082.bundle outside the repository. No production service/config/data/DNS changes. This work implements an actual broker startup prerequisite, not another runtime prototype or a completed release-stage1.

## Implementation

Node image ENTRYPOINT uses util-linux flock with a persistent owner-private directory/file and inherited FD9, matching Rust WriterLock's inode protocol. It rejects symlink/hardlink/permissions errors and rechecks the opened inode. Competing startup returns75 before Node can unlink/bind the broker socket. Compose mounts a separate private runtime_writer volume only into runtime. Node main verifies FD identity before socket modification; this check alone cannot prove lock ownership, and privileged entrypoint bypass remains outside cooperative exclusion.

The Rust executable is still the read-only inspector. The actual privileged-manager assembly, trusted policy collector, safe old-writer shutdown, disabled restart policies, surviving operations/leases and create/delete inventory refresh remain incomplete. A future Rust process must share this exact volume/inode. A lock in another directory is not exclusion.

## Local verification

- Full Rust workspace:219 passed,1explicitly ignored real Docker opt-in. Five added Linux interop/fork tests cover Rust-held exclusion, Node-held exclusion and SIGKILL release, unsafe/link metadata rejection, and bare Node without the inherited descriptor. The Node-held test also executes the actual descriptor guard.
-21 existing Node broker policy/server tests pass.
- cargo fmt --check and workspace Clippy with -D warnings pass.
- Shell syntax checks pass; scripts/test-runtime-writer.sh refuses outside explicit disposable GitHub-hosted CI with exit64 before Docker access.

## Disposable image test

CI builds the actual pinned-base Node image with flock, launches the real broker with network none/read-only/cap-drop ALL/no-new-privileges/resource limits and private named volumes. Only completed Docker ping calls are issued. A competing broker must exit75 and leave the first socket responsive. After SIGKILL, the second broker must start and answer ping. Cleanup requires fixture labels and never prunes shared resources. This verifies image/lease behavior, not full Docker mutation/session crash recovery or target-server capacity. The first real image build installed flock2.42.3-r1; that exact version is now pinned. Final release reproducibility still requires retaining the tested APK/image artifacts.

CI result remains to be recorded. No300-site/soak/storage-quota/backup-restore or legal compliance claim follows.

## Deployment and rollback boundary

Do not deploy to production under this task. Existing deployed images do not acquire this lock; merely mounting a volume cannot make them cooperative. Future switching requires a maintenance/handoff protocol that proves their stop and disables competing restart policies, then settles daemon operations and leases before fresh recovery/readiness. Releasing a process lock after crash is not that proof. Code/image rollback with Rust disabled may retain the lock volume; never delete/recreate a lock inode while any writer can use it. No user-data migration was added.

## First CI failure and deterministic correction

[Run47664617636](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47664617636), commit6bfaa42: real Docker writer-image/competing-start/SIGKILL test PASSED, but rust-experiments FAILED in lock_excludes_other_processes_and_releases_after_drop (29 instead of0 after drop). No test was disabled or loosened.

CLOEXEC closes the descriptor only at exec; a concurrent fork can retain an unrelated owner's open-file-description transiently. A new deterministic test deliberately retains the inherited descriptor while the owner drops its lease. Disabling the explicit unlock reproduces exit101, with29 instead of0. Restoring it passes. WriterLock now explicitly unlocks at last legitimate owner's drop (also on post-acquisition validation failure); the captured owner PID prevents a copied child object from unlocking the live parent's lock. Controller Arc guards still retain the object through accepted operations. A process crash and old daemon/session quiescence remain separate concerns.

Review also confirmed that nondefault writer-directory ancestors must be trusted/nonreplaceable; leaf0700 alone is insufficient. Default Compose private volume maintains that trust boundary. Corrected CI confirmation is recorded below.

## Corrected CI confirmation

Code commit `8ca356444c7f1b8cfd0960534ad372cedd6ffaeb`: [run47665350065](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47665350065) completed successfully, all16 jobs. The real Node broker image test passed with pinned flock2.42.3-r1, along with Rust219 tests, existing real PHP/Docker hardening and startup regression, PostgreSQL, browser, backend/frontend and dependency checks. The local writer-lock suite also passed10 consecutive complete invocations after the deterministic fork fix; no assertion was relaxed and no automatic retry was added to CI.

## Executable integration review

The current DB pins the PHP container ID but does not persist complete independently approved companion/image/network policy or the original SFTP public key. CompanionPolicy deliberately requires independently trusted exact Env/Cmd/Entrypoint; copying these from the inspected container would invalidate its security boundary. The next integration slice needs durable approved resource metadata and SFTP configuration plus a bounded consistent SQLx inventory reader, wired to actual provisioning/deletion. Legacy resources require explicit reviewed adoption rather than silently trusting their current Env. All lifecycle paths (including Caddy, package builds, SFTP/net2ftp, terminal, admin/bot/restore) must use the single cutover point before readiness.

The Node shutdown handler currently does not establish that upgraded terminals or accepted daemon work have finished. This remains an OPEN handoff blocker. The image test issued only completed ping requests, so it cannot close that finding or authorize Rust startup after a real broker crash.
