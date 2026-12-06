# Existing Rust executable native SFTP audit

Base09a45c4. Production unchanged. Local Arch/i5-12450H: workspace fmt and Clippy-all-targets passed;11 metadata/CLI tests passed,2 strict reference helper regressions and5 existingfleet tests passed; runtime-store3 unit tests passed. Guarded PostgreSQL fixtures compiled but did not run locally without the disposable socket, and Docker fixture refuses local execution. Full workspace test and actual SQLx/Docker/executable integration await CI. Limited local disk prevented a new full link of all debug test artifacts; do not treat targeted tests as the full suite.

New actual PG fixture covers consistent bounded policy, exact applied/desired pins, blocked-owner retention, redacted Debug, missing private configuration, nil identities, pending/uncertain, drift, duplicate IDs/ports and full-snapshot revalidation. Synthetic native tests cover immutable independent image/key/command inputs, restart rejection, owner/network/volume membership, stale configuration rediscovery and CLI opt-in/private URI redaction.

The actual existing Docker/SFTP lab now builds/invokes the one-shot executable against its disposable PG and owned container. It must reject unless-stopped, accept only after the harness explicitly changes its own container to restart=no, reject changed persisted key and uncertain policy, then accept the restored metadata. Real SSH/chroot/wrong-key/key-rotation/stopped reconstruction assertions remain enabled. This is a component test on GitHub Ubuntu24.04 with tmpfs PostgreSQL, not the physical target or full300-site hosting benchmark. No claim of writer readiness/host isolation/full recovery follows.

CI result pending. Invocation/configuration/rollback: docs/NATIVE_SFTP_AUDIT.md.
