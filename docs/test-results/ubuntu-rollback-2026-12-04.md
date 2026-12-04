# Ubuntu installer rollback safety — 2026-12-04

Read-only review found host-config rollback could remove isolation guards and restart Docker while dynamic project/SFTP containers outside Compose remained or could restart. Repeat inventory alone cannot prove completion of already accepted daemon requests.

The bounded remedy refuses automatic host-config rollback after ANY supported platform startup attempt. A protected one-way marker and snapshot stage are recorded BEFORE Compose/systemd start; writes and parent directories are fsynced. Marker access uses O_NOFOLLOW, descriptor-based owner/regular-file/mode0600/nlink1/content checks. Failure prevents startup. Unknown/missing snapshot stages, known platform writer containers (names or Compose labels), managed/restartable containers and ambiguous/unavailable Docker inventory refuse before mutations. Only clean preparation/early installation rollback remains supported. Local Docker socket is pinned; remote contexts are ignored. No user containers are killed/deleted to make rollback possible. Guards remain installed if later checks fail.

Verification: bash tests/install-ubuntu.sh passed21 sandbox rollback scenarios plus temporary data-root/symlink/corruption cases, durable-marker content/mode/hardlink checks, recorded call ordering and failed fsync/write refusal. Existing Ubuntu plan/firewall tests remain. bash-n and git diff-check passed. CI now executes the full sandbox script rather than only syntax checks. No live host commands or production changes occurred.

```sh
bash -n scripts/install-ubuntu.sh
bash tests/install-ubuntu.sh
```

This restriction deliberately prevents unsafe automatic rollback after application startup. Complete application/image/data rollback is still a separate reviewed maintenance/backup/restore workflow; this patch does not prove a clean-host VM installation, full recovery or RHEL compatibility.
