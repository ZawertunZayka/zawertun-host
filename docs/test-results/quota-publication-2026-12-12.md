# Fenced account image publication — 12 December 2026

Code: `cbc18c182417d7d6e7c3e0e2e06fc3f84dd6ed6f`.
[CI48990428728](https://github.com/ZawertunZayka/zawertun-host/actions/runs/48990428728)
completed19/19success; root job150683450156. Disposable hosted Ubuntu24.04,
actual root locks, systemd/Docker read-only guards, loop/ext4 copies. This is not
a physical i5/HDD load test, power-loss test or production migration.

After the existing1200→512MiB copy/shrink proof, the new private fixture copies
both images into publication layout and writes a matching two-project manifest.
It uses the actual global backup lock, creating a private empty lock only when
absent on the disposable runner, never replacing/unlinking an existing lock.
Known consumers are checked stopped and no image may have a loop association.

Three separate child processes exit abruptly:

| Boundary | Observed state | Recovery |
| --- | --- | --- |
| Source image moved to retained path | old_retained / publishing | Install verified candidate |
| Candidate installed as active image | candidate_active / publishing | Replace preserved-bindings manifest |
| Manifest renamed before directory fsync | manifest_published / publishing | Re-fsync inventory and complete intent |

A fresh process/context classifies exact hashes and resumes each state. Final
publication is repeated idempotently; new quota/generation match intent and
project bindings remain identical. Original image SHA256 and raw manifest bytes
are retained. Both new and retained ext4 images are mounted read-only/no-replay,
checking project contents, attributes, selected xattrs, symlinks and hardlinks.
The migration marker remains present even after successful publication.

Confirmed marker:

```text
publication_image_crash_resume=true publication_manifest_crash_resume=true
publication_idempotent=true retained_source_manifest=true
published_ext4_verified=true publication_fence_retained=true
production_ready=false
```

All prior journal/shrink/oversized payload checks, backup roundtrip and static
watcher shutdown checks remain successful. Backup retains full_stack_restore=false.
Local26quota tests include9publication cases: crash-state resume, no-overwrite,
wrong size/hash/bindings, unrelated retained files, attached loops/freeze state,
guard failure, published-state mismatch and directory barriers before intent.

The library does not resize, unmount/detach, start services, change PostgreSQL or
.env, remove backups or clear the fence. Partial file creation with uncertain
contents fails closed for investigation; it is not automatically deleted or
repaired. A hash is not independent filesystem/content attestation. Complete
namespace/consumer quiescence, versioned full metadata inventory, DB/config
coordination, actual rollback and operational finalization remain release gates.
No physical server, existing account or secret changed in this stage.
