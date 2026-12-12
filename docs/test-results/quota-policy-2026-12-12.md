# Quota policy and shared reader acceptance — 12 December 2026

Code: `1c9b7c77964ba6923f802f154898fc93490761fb`.
CI: https://github.com/ZawertunZayka/zawertun-host/actions/runs/48987822573
Result: 19/19 jobs successful. GitHub-hosted disposable Linux runner; not the
physical i5-4440, not HDD capacity or a 300-site throughput experiment.

Previous runs 48987448132 and 48987511210 failed 18/19: the compatibility
fixture implicitly inherited the new512-MiB maximum while explicitly requesting
1200 MiB. The fixture now pins legacy capacity; kernel quota and data assertions
were retained. Restore still uses the new default, exercising legacy metadata
compatibility. No tests were removed and no production security gate changed.

Confirmed root-lab markers:

- shared_pool_verified=1, unequal_usage=1GiB+10MiB, kernel_enospc=true,
  separate_account_writable=true, remount_restore=true.
- legacy_account_migration=true, rollback=true,
  inode_hardlink_xattr_preserved=true, remount=true.
- shared_backup_roundtrip=true, identities_preserved=true,
  private_archive_preserved=true, shared_quota_preserved=true,
  **full_stack_restore=false**.
- lost_watch_shutdown=true, sigterm_shutdown=true, automatic_reload=true,
  wrong_sibling_denied=true, whole_pool_denied=true, generation_fenced=true,
  trusted_reload=true, new_project_requires_restart=false,
  **production_ready=false**.

The new offline assessment is prerequisite-only, covered by six unit tests.
Subsequent local tests additionally reject concurrent and hardlinked locks.
It neither modifies images nor proves that their allocated inode layout can
shrink. No 1200→512 migration, full systemd/SELinux reader acceptance, full-stack
300-site load test or physical-server deployment occurred in this stage.

Configured new defaults are512MiB per account and163840MiB (160GiB) globally.
Explicit existing installation policies are preserved. Three hundred new pools
need150GiB; this arithmetic is not a measured platform capacity certification.
