# Public application update — 2026-12-07

The operator explicitly authorized updating the existing server and public site.
Application source: 8027c49ba2926f4b7ad985605434958cd00f42e0; both CI runs
47775647257/47775653926 passed all19jobs before deployment.

Protected source/settings and actual container images were archived with SHA-256
verification. A verified daily backup and final migration backup were created;
final backup held application writers stopped during switching. Credentials,
environment contents and private data were never committed or printed.

Candidate runtime-broker/backend/Caddy images built on the server. A network-none
PostgreSQL clone restored the backup and successfully ran candidate migrations;
account/project counts remained1/1. This was an application-schema test, not full
platform restore acceptance. The clone was stopped afterwards and retained.

Updated backend, existing Node runtime broker, frontend and Caddy build recipe.
Compose gained the shared writer-lock volume and default MAX_RUNNING=30.
PostgreSQL, MariaDB and Tunnel containers were retained; no OS, SSH, Tailscale,
firewall or DNS changes. Existing environment limits and Microsoft configuration
were preserved. Rust writer/static experimental delivery were NOT activated.
Core identity/project/domain/Microsoft-binding fingerprint matched before and
after. Previous source and images remain protected on the server for recovery;
never automatically roll back older code after new public writes.

Verified after switch:

- Public panel and /api/health HTTP200; all five health components report ok.
- Apex HTTPS redirects301 to https://www.zawertun.com/.
- Existing static project responds HTTP200 over its public domain.
- Microsoft auth options remain microsoft with public registration false.
- Fresh Microsoft start HTTP200 generates tenant-specific Authorization Code
  request, PKCE S256, state/nonce and exact www callback; scopes only openid,
  profile/email. No school credentials used and no completed school login claimed.
- Frontend entrypoint HTTP200 using curl. A Python urllib request returned403;
  its cause was not established. In-app browser was disabled in user settings,
  so no claim of post-deployment visual/browser acceptance.
- Backend/runtime healthchecks pass, application restart policies unless-stopped;
  existing platform and storage systemd units remain active.

Remaining: full school/admin login by authorized user, full-stack300site tests,
continuous Rust lifecycle/handoff/consumer recovery and complete release gates.

## New requirement: shared account disk

Existing per-project image reserves1200MiB for the legacy project, despite about
1MiB actual data. Current UI/account admission subtracts reserved image capacity.
The operator clarified that up to5projects must SHARE1200MiB by actual combined
usage, without equal partitions (e.g.1GiB+10MiB). Do not fix by only changing the
UI or checking file-manager uploads: PHP/SFTP writes also need a kernel-enforced
aggregate cap. Shared account filesystem/migration requires separate acceptance;
no live filesystem shrinking or quota bypass was performed.
