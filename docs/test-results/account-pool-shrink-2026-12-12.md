# Copy-only account-pool shrink — 12 December 2026

Code: `20dd9b297f57ff6059d48fffe0f815017a2e5d07`.
[CI48988424910](https://github.com/ZawertunZayka/zawertun-host/actions/runs/48988424910)
completed19/19success; root job150677170086. Hosted disposable Ubuntu24.04,
real loop/ext4, not the physical i5-4440/HDD and not a load benchmark.

The fixture formats a private1200MiB filesystem, populates two projectUUID
paths with distinctUIDs, streams/fsyncs a separate image copy and verifies its
SHA256. Only the unmounted copy receives e2fsck and resize2fs512M. Its actual
block count/size must fit exactly512MiB before truncation, independent of Python
assert optimization. Fsck and read-only/no-journal-replay mount follow.

Independent checks cover contents, UID/GID/mode/mtime fingerprint, selected
file/directory user xattrs, symlink targets and hardlink equivalence/count.
Legacy tree_sha alone does not cover xattrs or hardlink topology; raw inode
numbers are not promised. This fixture does not test arbitrary ACL/security
xattrs, sparse-layout preservation or all possible ext4 feature combinations.

A separate source copy gets600MiB real allocated data; resize to512M must fail
without truncating its1200MiB backing file. Fsck remains clean. The original is
remounted read-only/no-replay and its projects reverified; its full-image SHA256
remains unchanged after all operations. All loop mounts are normally unmounted
and checked before fixture removal; no production path or service is opened.

Confirmed marker:

```text
offline_copy_shrink_1200_to_512=true two_project_uids=true
content_attributes_hardlinks=true original_sha256_unchanged=true
readonly_rollback=true oversized_refused=true
inode_numbers_guaranteed=false production_ready=false
```

Other existing root fixtures retained kernelENOSPC/remount, legacy migration
rollback, shared backup identity/quota checks and watcher lost-watch/SIGTERM
shutdown. The backup marker remains `full_stack_restore=false`.

To reproduce, use the existing hosted `rust-docker-adoption` workflow opt-in.
Never forge runner flags or run this destructive fixture on production. Local
`python3 -m unittest discover -s tests -p test_shrink_geometry.py` passes3tests
without root/mounting, rejecting missing/duplicate/malformed/oversized geometry.

Remaining gates: versioned complete inventory, durable prepare/publication
journal, interrupted-state recovery, trusted consumers quiescence, offline
configuration update, writable activation and operational rollback acceptance.
No existing account was reduced and no production migration command is added.
