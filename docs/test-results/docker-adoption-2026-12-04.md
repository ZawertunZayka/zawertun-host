# Disposable real Docker adoption lab — 2026-12-04

Separate GitHub-hosted Ubuntu24.04 VM, actual Docker daemon/cgroups v2/AppArmor and repository PHP image. This is a functional integration test, not a4CPU/13GiB constrained capacity test, i5-4440 benchmark, HDD test, long soak or AlmaLinux/Rocky/Ubuntu26 acceptance.

The workflow job `rust-docker-adoption` builds docker/php/Dockerfile with its existing pinned base. The shell harness checks builtin seccomp/AppArmor/cgroups v2, creates a single random project/owner/internal network and runs actual PHP HTTP without publishing ports. It verifies kernel UID/GID1000, NoNewPrivs1, Seccomp2 and effective memory128MiB/no-swap/CPU0.25/PIDs64 limits before and after the Rust test.

Rust validates actual container/network inspect metadata against the trusted policy, stops and starts through immutable-ID BollardOperations, and checks active versus detached network membership. This is intentionally strict: real normalization differences must be investigated and tested without disabling safety checks.

The test is `#[ignore]` for ordinary local cargo test and requires GitHub-hosted environment plus explicit opt-in when invoked directly. The dedicated job runs `--ignored`; absence of required lab configuration fails rather than silently skipping. Local syntax/guard/compilation/Clippy checks passed; consult the job result for actual execution evidence.

Harness: scripts/test-runtime-docker.sh. It refuses inherited remote Docker contexts, never prunes or deletes platform data, verifies lab labels/immutableIDs before cleanup, deletes only its exact created objects/unique image tag/marked owned temporary directory, and emits limited diagnostics without Env/raw inspect. No production service/network/DNS/firewall changes.

Not covered: complete managed inventory/companion accounting, multi-user isolation, external host/infrastructure packet denial, loop/ext4 quota enforcement, RHEL SELinux Enforcing, fault recovery/sole-writer handoff, load300/soak/backup restore. Inspect validation remains insufficient as kernel or topology attestation on a production host.

Pierwszy realny CI run47248660709: PHPHTTP/kernel UID/AppArmor/seccomp/cgroups passed, Rust odrzucił Isolation. Przyczyną jest wymaganie jawnego OomKillDisable=false zamiast obsługi null/unset na cgroups v2; opcja nie jest tam wspierana. Walidator odrzuca true, akceptuje unset/default; limity memory/swap i test kernela pozostają obowiązkowe. Dodano regresję i ograniczoną diagnostykę tego pola. Źródło: https://docs.docker.com/engine/containers/runmetrics/ . Dalszy realny test pozostaje wymagany; nie wyłączono joba.

## Confirmed execution

[CI47308200984](https://github.com/ZawertunZayka/zawertun-host/actions/runs/47308200984) and its paired run47308215285 both completed successfully at commit48582c0. The real Docker job144956505799 passed its explicitly enabled test: actual running/stopped/restarted PHP configuration, pinned-ID Bollard stop/start and exact active/detached network membership. HTTP and kernel UID/GID1000, AppArmor/no-new-privileges/seccomp and effective cgroups v2 limits were verified before and after the Rust test. The daemon reported OomKillDisable=None. No stopped-network normalization exception was necessary.

This closes the initial real-daemon configuration compatibility regression for the tested Ubuntu24.04 CI environment only. It does not enable the manager on production, prove full inventory/recovery or establish300-site capacity.
