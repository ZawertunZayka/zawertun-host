# Quota intent journal acceptance — 12 December 2026

Code: `81b8f4f6bc66ca056d0b5e9b1e80e3d647be230f`.
[CI48989261712](https://github.com/ZawertunZayka/zawertun-host/actions/runs/48989261712)
completed19/19success; root job150679768601. Hosted disposable Ubuntu24.04 with
actual root-owned files, kernel locks and loop/ext4; not production i5/HDD,
not a300-site benchmark or host power-loss/reboot experiment.

The fixture begins an intent in a separate process and calls os._exit(23),
skipping context cleanup. Another process can acquire the released kernel locks
and read the persisted intent. The broker's actual migration_pending predicate
sees its existing marker under the private fixture root. A source-image and
manifest SHA256 are stored; supplied hashes remain the trusted caller's duty.

After copy-only shrink and read-only content/metadata verification, the journal
moves to verified with the candidate SHA256 and reopens identically in a new
process. A partial replacement file is fsynced; further inspection must refuse,
preserving pending and temporary files. No publishing phase or image switch is
performed by this integration fixture. Local journal unit tests exercise strict
schema/UUID/hash/CAS, monotonic transitions, exclusive root locks, symlink/
hardlink/permissive/oversized rejection, failed fsync/replace and legacy-format
refusal. Aborted and published records retain their fence; no clear API exists.

The600MiB oversized fixture now also remounts read-only after failed resize,
verifying the payload's exact size/SHA256 and both project records. Original
source-image SHA remains unchanged. Confirmed markers include:

```text
journal_abrupt_exit_fenced=true journal_verified_reopen=true
journal_interruption_refused=true offline_copy_shrink_1200_to_512=true
original_sha256_unchanged=true readonly_rollback=true
oversized_refused=true oversized_content_preserved=true
inode_numbers_guaranteed=false production_ready=false
```

Backup capture regression: insert pending marker between its fast check and
writer-lock acquisition. Previous code fails the new test; fixed code refuses
before freeze/archive, including a broken symlink marker. Positive shared backup
roundtrip remains green, explicitly retaining full_stack_restore=false.

Local checks:11journal tests,1capture-race test,3geometry tests and7shared-backup
format tests passed. The root CI also retains existing legacy migration rollback,
shared quota ENOSPC/remount and watcher lost-watch/SIGTERM/reload acceptance.

Next gates remain actual image/config/PostgreSQL publication, complete versioned
metadata inventory, recovery after every interrupted publication boundary,
trusted consumers/mount-namespace quiescence, global backup-service serialization
and an independently verified finalizer/rollback. This library alone must not
be used as a production migration command. No physical server was changed.
