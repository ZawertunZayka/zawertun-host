# Authorized shared-account migration — 2026-12-09

Production release: `6422a7ca685d846ed4b56157c0b1c4a026be9f0b`, branch rust-core.
Server: existing Ubuntu26.04 installation; no OS/network/SSH/Tailscale/DNS change.
Experimental Rust Docker writer remains disabled. This is a storage integration,
not confirmation of300site capacity or the completion of the whole roadmap.

## Evidence before switching

- One existing user, one running static/no-container project; legacy image1200MiB,
  approximately1MiB used, original project root UID1000/mode0755.
- Existing user and operator policy both allow5projects. No equal partitions added.
- Fresh legacy migration backup `20261209T075719Z` passed strict verification.
- Root-private source/config backup and previous images retained under
  `/root/zsti-shared-preflight-20261209`; no secrets copied into this repository.
- CI48256208026 (e5400e5) and CI48256580706 (6422a7c):19/19jobs success.
- CI48255899014 initially failed the Rust OSV gate. serde_json1.0.157 fixed the
  active advisory; scanner was preserved. Its real migration/backup job passed.
- Real disposable ext4 proofs:1GiB+10MiB, ENOSPC, separate-account isolation,
  migration prepare/rollback/fault injection/commit, inode/hardlink/xattr
  preservation, fresh remount, shared backup extraction and restored writes.

## Switch

Built candidate backend and Caddy/frontend images before maintenance. Stopped
platform containers then root broker/Docker. Offline checks use containerd task
inventory when Docker is down to avoid socket activation. Reused the existing
image, moved its entries into the project leaf and bind-mounted the same UUID
path. No formatting, resizing or SQL identity migration occurred. The prepared
migration content fingerprint matched before commit. Durable journal fenced
broker admission until commit; matching nonsecret root policy is installed.

Broker account mode and the application became healthy. Initial public check
returned Cloudflare530: the existing Tunnel container had been manually stopped
by maintenance and was not in the default Compose startup profile. Starting that
same container restored public access. No tunnel credentials/routes/DNS changed;
its restart policy remains unless-stopped. No postpublication data rollback ran.

Observed common pool:1200MiB logical cap, approximately1MiB filesystem use and
1086MiB available for unprivileged new writes. Ext4 metadata/reserved blocks
explain the difference; the UI now displays available bytes from statvfs.
No filesystem tuning was applied to increase this figure artificially.

## Postmigration checks

- Fresh account-format migration backup `20261209T080401Z`: `.complete`, SHA-256
  inventory and strict account image/owner/binding/archive checks passed.
- Existing public project: curl HTTP200 and response SHA-256 equals the retained
  index.html. PostgreSQL project UUID/owner/quota/runtime/state tuple unchanged.
- Microsoft initiation HTTP200, exact www callback, code flow, PKCE S256,
  state/nonce and scopes limited to openid/profile/email. No school password used.
- Public health: backend/PostgreSQL/MariaDB/Docker/storage all ok.
- Docker and host systemd startup remain enabled; broker is a Docker dependency.
  Existing Cloudflare container running with unless-stopped restart policy.
- Python urllib public request returned403 while curl returned200; the reason for
  that client-dependent response was not established. No WAF configuration changed.
- An early verification invocation selected the prior completed snapshot while
  the new backup was still partial and correctly rejected the absent account
  artifact. Verification was repeated against the exact completed080401 snapshot.

## Remaining limits

Full credentialed school/admin login requires the authorized user. The origin
flow checks do not replace login. No browser visual verification (CUA disabled),
production reboot, full-stack empty-target shared restore, RHEL SELinux Enforcing
PHP/SFTP run, or300site/60minute load test is claimed. Shared backup filesystem
roundtrip is separate from full PostgreSQL/MariaDB disaster recovery.

Private operator artifacts retain exact identities/fingerprints. Public report
intentionally omits project domains, student identities and authentication data.
