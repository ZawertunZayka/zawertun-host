# Shared Node/Rust writer prerequisite — 2026-12-06

Local Arch Linux / i5-12450H; no local Docker daemon. Source backup: pre-shared-writer-38ee082.bundle outside the repository. No production service/config/data/DNS changes. This work implements an actual broker startup prerequisite, not another runtime prototype or a completed release-stage1.

## Implementation

Node image ENTRYPOINT uses util-linux flock with a persistent owner-private directory/file and inherited FD9, matching Rust WriterLock's inode protocol. It rejects symlink/hardlink/permissions errors and rechecks the opened inode. Competing startup returns75 before Node can unlink/bind the broker socket. Compose mounts a separate private runtime_writer volume only into runtime. Node main verifies FD identity before socket modification; this check alone cannot prove lock ownership, and privileged entrypoint bypass remains outside cooperative exclusion.

The Rust executable is still the read-only inspector. The actual privileged-manager assembly, trusted policy collector, safe old-writer shutdown, disabled restart policies, surviving operations/leases and create/delete inventory refresh remain incomplete. A future Rust process must share this exact volume/inode. A lock in another directory is not exclusion.

## Local verification

- Full Rust workspace:218 passed,1explicitly ignored real Docker opt-in. Four added Linux interop tests cover Rust-held exclusion, Node-held exclusion and SIGKILL release, unsafe/link metadata rejection, and bare Node without the inherited descriptor. The Node-held test also executes the actual descriptor guard.
-21 existing Node broker policy/server tests pass.
- cargo fmt --check and workspace Clippy with -D warnings pass.
- Shell syntax checks pass; scripts/test-runtime-writer.sh refuses outside explicit disposable GitHub-hosted CI with exit64 before Docker access.

## Disposable image test

CI builds the actual pinned-base Node image with flock, launches the real broker with network none/read-only/cap-drop ALL/no-new-privileges/resource limits and private named volumes. Only completed Docker ping calls are issued. A competing broker must exit75 and leave the first socket responsive. After SIGKILL, the second broker must start and answer ping. Cleanup requires fixture labels and never prunes shared resources. This verifies image/lease behavior, not full Docker mutation/session crash recovery or target-server capacity. Image package resolution/version is recorded by the CI step; final release reproducibility still requires pinning/retaining tested APK artifacts.

CI result remains to be recorded. No300-site/soak/storage-quota/backup-restore or legal compliance claim follows.

## Deployment and rollback boundary

Do not deploy to production under this task. Existing deployed images do not acquire this lock; merely mounting a volume cannot make them cooperative. Future switching requires a maintenance/handoff protocol that proves their stop and disables competing restart policies, then settles daemon operations and leases before fresh recovery/readiness. Releasing a process lock after crash is not that proof. Code/image rollback with Rust disabled may retain the lock volume; never delete/recreate a lock inode while any writer can use it. No user-data migration was added.
