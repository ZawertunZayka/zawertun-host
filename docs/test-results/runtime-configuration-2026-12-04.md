# Runtime configuration adoption checks — 2026-12-04

Code base:82db1b4 plus this patch, rust-core. Local development laptop (i5-12450H), synthetic inspect fixtures, no constrained4CPU/13GiB environment, no realDocker/kernel/HDD workload and no production access.

## Implemented

`php_profile::verify_php_configuration` builds on the actual resource-profile verifier. It requires a trusted immutable image/network ID, exact project-only writable bind and separate read-only rootfs, UID/GID1000, no extra capabilities/devices/group access, no-new-privileges without unconfined overrides, private namespaces/runc, required masked/read-only paths, matching trusted AppArmor/SELinux metadata, bounded template tmpfs and JSON logs. Negative OOM adjustment and realtimeCPU privileges are rejected. Published ports, extra attachments, mounts and volume inheritance are rejected. Configuration normalization is deliberately strict until real daemon fixtures are reviewed.

The scheduler-owned candidate requires restart policy `no` and no auto-removal. Existing Node templates still use `unless-stopped`; this patch does **not** change them or adopt them silently. Explicit future handoff must update both the Node broker template and persisted/runtime state safely.

`network_profile::verify_network_profile` verifies exact pinned ID/name/project label, internal local bridge with explicit false flags, expected bridge option, no unexpected peers/services/config source and exact pinned endpoint membership (project plus at most15 trusted infrastructure endpoints). A trusted attachment flag requires presence for an active endpoint and absence for a sleeping/detached project. It must come from independently reconciled runtime state, never be guessed from this same network response.

## Tests

12 PHP configuration tests and7 network tests passed. Full workspace:144 passed,0failed; fmt and Clippy-Dwarnings passed. Missing/unlimited/host namespace/device/extra bind/tmpfs/owner/image/network/port/restart/log configuration is rejected. Valid AppArmor/SELinux and stopped-project cases are covered.

```sh
cd rust
cargo test --locked -p zawertun-runtime-inspector --test php_profile --test network_profile
cargo test --locked --workspace
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
```

## Remaining activation barriers

These are pure validators, not enforcement or full inventory discovery. Executable startup and BollardOperations construction do not yet mandate them. Mount sources need descriptor-based storage verification; inspect metadata does not prove filesystem integrity or no symlink races. LSM labels/profile names do not prove Enforcing kernel policy, and default seccomp depends on daemon/host validation. Effective cgroup limits and complete companion accounting are still mandatory. Internal networks alone do not prove host gateway or infrastructure isolation; firewall/packet tests remain necessary. Sequential inspect responses are snapshots, not a transaction with Docker; exclusive writer handoff and crash reconciliation remain required.

Reference baseline: [Moby OCI defaults](https://github.com/moby/moby/blob/master/daemon/pkg/oci/defaults.go); [Docker runtime options](https://docs.docker.com/engine/containers/run/); [bridge networking](https://docs.docker.com/engine/network/drivers/bridge/). No new capacity or performance claim.
