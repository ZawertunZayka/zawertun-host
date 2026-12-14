# Quota rollback and PostgreSQL reconciliation

Code: eb940e75be77fa62f55d8fa8b62feea5acc71ea1.
CI: https://github.com/ZawertunZayka/zawertun-host/actions/runs/48991922139
Result: 20/20 successful jobs. Runner is disposable GitHub-hosted Ubuntu;
this is not the physical i5-4440/HDD server and not a capacity benchmark.

Root ext4 lab confirms reverse image-rename and manifest-replace interruption
recovery, idempotent rollback, exact original manifest, preservation of both
filesystem copies and retained migration fence. Log marker:

```text
rollback_image_crash_resume=true rollback_manifest_crash_resume=true
rollback_idempotent=true original_manifest_exact=true
both_ext4_copies_preserved=true rollback_fence_retained=true
```

Dedicated accountQuotaReconcile PostgreSQL job passes the two-client CAS/replay,
rollback, stale inventory, microsecond timestamp and audit collision fixture.
No authentication secrets or request prose enter plans; terminal request history
and unrelated owner metadata remain unchanged.

These are separate filesystem and database fixtures, not a complete operational
migration/restore test. Config publication, complete metadata attestation,
unallocated reservations and finalizer remain gates. Production was unchanged.
