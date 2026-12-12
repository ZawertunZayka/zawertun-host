# Product design deployment — 2026-12-12

App release15d4f153ecdead806a3004e4ff5c78b023a84721, existing rust-core branch.
CI48982589765 completed19/19jobs, as did initial redesign CI48982219070.
Source/design rationale and reviewed upstream revisions are in root DESIGN.md
and docs/FRONTEND_REDESIGN_2026-12-12.md.

## Observed recovery and switch

Operator confirmed the server was intentionally off, then powered it on. While
off, Cloudflare returned530 and SSH timed out; no configuration fix was attempted.
After boot, Tailscale and SSH returned; storage, Docker and platform units were
active. The account broker restored its pool before Docker; two existing running
static sites subsequently returned HTTP200. This is one observed operator boot,
not a fleetwide/fault-injection reboot certification.

Root-private source/config backup and previous image references retained in
`/root/zsti-design-release-15d4f15`. Candidate backend/Caddy images built before
switching. Existing sponsorship/donation build arguments preserved privately.
Only backend and Caddy were recreated. PostgreSQL, MariaDB, Node runtime broker,
Cloudflare, root storage, SSH, Tailscale, firewall, domains and disks were not
reconfigured. Database schema/migration source files were identical before/after.

## Verification

- Backend, PostgreSQL, MariaDB, Docker and storage health:allok.
- Public page references the new JS/CSS assets; both downloaded asset SHA-256
  values match the files in the running Caddy image.
- Two existing public static sites:HTTP200.
- Application .env byte digest unchanged; Microsoft mode and closed registration
  preserved. Experimental Rust writer remains disabled; static reader stays Python.
- Local/CI browser fixtures cover both themes, mobile/desktop, contrast, login,
  capacity requests, PHP selection, retry and keyboard disclosure. Fixture
  screenshots do not prove an authenticated production school login.

The follow-up disk-full message c5257a9 is separate from this frozen15d release.
New Rust binding-attestation work remains experimental and is not deployed.
300site/HDD/long-load and full-stack disaster recovery acceptance remain open.

## Backup operations follow-up

The installed daily backup timer was disabled and had never triggered. After
verifying its existing fixed ExecStart and persistent daily schedule, enabled it
and started the existing service. Schedule03:00UTC, Persistent=true; previous
unit text/state retained privately alongside the deployment backup. This is a
separate authorized operational fix, not an OS/network change. A successful new
backup still requires completion and strict verification before being claimed.

## Completed follow-ups

- Daily shared backup20261212T140929Z completed through the installed service;
  separate strict migration-verify passed. Timer is enabled/active. External
  backup storage is still not configured; no offsite durability claim.
- Frontend follow-up5b23b99 (CI48983826083:19/19success) deployed Caddy-only with
  source/image rollback retained in /root/zsti-frontend-followup-5b23b99. Backend
  remains15d4f15. Public JS/CSS hashes match the image; safe disk-full guidance
  is present in served JS. .env, runtime, storage and databases unchanged.
- Experimental Rust shared reader's real mounted lab passed in the same CI,
  including sibling/foreign-account/whole-pool refusal, fresh state and generation
  fencing. It was not installed/enabled on production; backend gate remains.
