# Zawertun Host — deployment status

Last verified: 2026-10-11 UTC.

## UI CHANGES

- Polish control panel has a denser dashboard, useful sidebar, project overview/actions, project tabs, tables and responsive file manager/editor, database screens, terminal, SFTP help and admin overview.
- Light, dark and system themes are available and saved in localStorage.
- Toasts, confirmations, loading/empty states, focus states, mobile drawer and responsive table overflow are implemented.
- Admin can inspect all project sites and project database metadata. The dashboard shows the latest platform updates; an ownership-scoped recent-activity API remains available for future use.

## NEW COMPONENTS

- `TerminalView` is split into a lazy frontend chunk; lightweight syntax coloring is used in the editor.
- Adminer at `https://pgadmin.zawertun.com` gives admins a separate way to inspect/edit the platform PostgreSQL database with a non-superuser role.
- Admin access to project MariaDB databases at `https://db.zawertun.com` is granted per database, not globally.
- `zawertun-host.service` starts Docker Compose at boot. Cloudflare Tunnel is ordered after the platform service. Active project and SFTP containers use Docker `unless-stopped` policies.

## EXISTING FEATURES PRESERVED

- Registration/login by username or email, authentication cookies, project creation and ownership checks, PHP/static containers, Caddy project routes, file operations/ZIP extraction, terminal, SFTP, MariaDB database provisioning and phpMyAdmin remain in place.
- Admin/ownership, database grants and traversal protections remain backend-enforced; no project receives the Docker socket.
- The account disk quota is configured as 4096 MB total and allocated across a maximum of three project slots. Projects already on disk retain their current 500 MB filesystem allocation until storage migration/resize is implemented; current accounts have room for additional project allocations.

## MOBILE

- Sidebar becomes a drawer; tables and file lists can scroll horizontally. Responsive CSS is included. A graphical browser/screenshot pass was not available in this shell session.

## ACCESSIBILITY

- Icon buttons have labels/tooltips, keyboard focus is visible, controls retain native keyboard behavior and contrast-aware theme colors are defined.

## BUILD

- Frontend typecheck and production build: PASS (Vite; dashboard, activity feed and BLIK support page included).
- Backend TypeScript check and full suite: PASS (107 tests, including slug filtering and activity feed coverage).
- Storage worker tests: PASS (4 tests).
- Existing 21-check integration suite had passed earlier; it was not repeated for these UI/admin/autostart changes.
- `systemd-analyze verify` was blocked in the unprivileged sandbox; the installed unit started successfully as `active (exited)` and ran `docker compose up -d` without error.

## PUBLIC DASHBOARD

- `https://host.zawertun.com`: HTTP 200; `/donate` also returns HTTP 200 and presents BLIK only.
- `https://hello.zawertun.com`: HTTP 404 during current verification; the `hello` demo route is not currently present.
- `https://db.zawertun.com`: HTTP 200, shared phpMyAdmin login.
- `https://pgadmin.zawertun.com`: HTTP 200, internal Adminer routed via Caddy/Tunnel.

## ROOT WEBSITE AND PROJECT DATABASE

- `https://zawertun.com` and the existing `https://zawe.zawertun.com` both route to the `zawe` project. The project now uses the PHP 8.3 runtime so its PHP application executes instead of being served as static source.
- The project SQL dump was imported into its platform-managed MariaDB database, and the PHP configuration now uses that database's generated credentials and the internal `database` service name.
- Public database-backed API check: HTTP 200 with 22 transactions. `private/config.php` and the SQL dump return HTTP 403. The `hello` project is currently absent from production; its hostname returns 404.
- Cloudflare apex DNS and the exact `zawertun.com` Tunnel ingress rule point to the existing `zawertun-host` Tunnel; the wildcard project route remains enabled. No IP-based A record or port-forwarding was added.

## WORKING

- Compose services: Caddy, backend, PostgreSQL, MariaDB, phpMyAdmin and Adminer are running; PostgreSQL and MariaDB are healthy. Backend `/api/health` reports backend, PostgreSQL, MariaDB, Docker and storage as `ok`.
- Three existing accounts each have a project. Current per-project saved quotas are 500 MB and remain unchanged; a future storage migration is needed to resize existing images.
- Platform administrator can see every project/site and database metadata. Admin DB credentials are available only through the authenticated admin panel.
- Existing user projects and their SFTP sidecars retain their current restart policies.
- Backup script: `sudo /opt/zawertun-host/scripts/backup.sh`.

## BROKEN

- No known broken public route after deployment. A startup race briefly caused 502s while Caddy was rebuilding; Caddy is now active and the public checks pass.

## NOT IMPLEMENTED

- FTP remains out of scope; SFTP is key-only and loopback-bound, so public learner access needs a separately secured Access/WARP path.
- Patreon donation link is not shown until its public URL is configured. PHP extension selection remains a future enhancement.
- Existing 500 MB project filesystems have not been grown to consume larger account allocations.

## READY FOR CLOUDFLARE

- Cloudflare Tunnel `zawertun-host` and free Universal SSL routes are active: `host.zawertun.com` to panel, `db.zawertun.com` to phpMyAdmin, `pgadmin.zawertun.com` to Adminer and `*.zawertun.com` to Caddy project routing.
- No server-IP A record, port forwarding, SSH, database port or Docker API ingress was added.
- Tunnel token is in `/opt/zawertun-host/.env.cloudflared`, mode 0600. The file is excluded from Git.

## RESOURCE USAGE

- Host RAM: 13 GiB total, 1.2 GiB used and 11 GiB available; 4 GiB swap unused.
- Root disk: 458 GiB total, 16 GiB used, 419 GiB available.
- Docker containers used approximately 568 MiB at the post-deploy sample; the new bot used 17.7 MiB of its 96 MiB limit. Services retain configured memory caps.
- Docker accounting: images 4.164 GB (3.821 GB reclaimable), container writable layers 1.569 MB, volumes 48.72 MB, build cache 1.961 GB (1.479 GB reclaimable). No cleanup was run.

## SECURITY TEST RESULTS

- Current backend suite includes ownership helpers, account storage allocation, vulgarity/public-figure slug rejection, path traversal, login identifier, package allowlist, origin, activity feed and editor escaping: PASS.
- Storage worker tests for file operations and path safety: PASS.
- MariaDB admin account receives grants per tenant database only (global `*.*` privilege check: false); PostgreSQL admin role is not a superuser and cannot create roles/databases. Both credentials were verified without printing values.
- This source tree is connected to the `ZawertunZayka/zawertun-host` GitHub repository. `.gitignore` excludes `.env`, `.env.*`, data and backups while allowing `.env.example`; live secrets were not added to source.
- No SSH, firewall, Wi-Fi, Cloudflare DNS or Tunnel credentials/configuration were changed as part of this UI/autostart deployment.

## TELEGRAM ADMIN BOT — 2026-09-24

- `zh-telegram-bot` is running under the optional `telegram` Compose profile as `@fdgjfhkdsiufhbktwrye123infdu_bot`. Its token, owner ID and separate internal API secret live only in `/opt/zawertun-host/.env` (mode `0600`); no secret is stored in this workspace.
- Bot-to-backend authenticated `/status` returned HTTP 200 and aggregate counts. Telegram `getMe` succeeded. The owner must open the bot and send `/start` once because Telegram prevents bots from starting private conversations; after that `/status` and notifications can be exercised interactively.
- Implemented `/status`, `/users`, `/user`, confirmed `/ban`, `/unban`, and confirmed `/role`. A ban immediately blocks Host auth, revokes sessions and stops only that user's project and SFTP containers. Unban/expiry does not restart them. Role changes protect the last administrator.
- Failed-login collection stores only opaque event ID, source and timestamp. Telegram alerts aggregate source, time window and count; passwords, login names and IP addresses are not collected for these events.
- Skarbnik's existing failed-login handler now records sanitized event timestamps. Backend created the shared import table during startup and imports events into PostgreSQL for retryable delivery.
- Tests: `npm test` PASS (42 tests), `npm run check` PASS. Integration verified owner-only access, target-only stop behavior, session revocation and no automatic restart. Production health reports backend/PostgreSQL/MariaDB/Docker/storage `ok`.
- Isolation: bot container has no published ports or mounts, read-only root, all capabilities dropped, 96 MiB memory cap and 48 PID cap. It has no Docker socket or database credentials.
- Not implemented: finance commands or direct PostgreSQL editing from Telegram. Financial controls remain outside this Host-management first version.
- Security follow-up: the BotFather token was supplied in this chat. Rotate it with BotFather after confirming `/start`, then replace only `TELEGRAM_BOT_TOKEN` in the protected `.env` and restart `telegram-bot`.
- Historical public smoke checks after the September backend deployment: `https://host.zawertun.com` returned HTTP 200 and `https://hello.zawertun.com` returned `Zawertun Host works!`. The later October check above is current: `hello.zawertun.com` returns 404 because that demo project is no longer registered.

## OPERATIONS

- Autostart: `sudo systemctl status zawertun-host zawertun-cloudflared --no-pager`.
- First admin: `cd /opt/zawertun-host && docker compose exec -it backend npm run create-admin`.
- Platform logs: `cd /opt/zawertun-host && docker compose logs -f backend caddy`.
- Restart platform: `sudo systemctl restart zawertun-host`; restart Tunnel: `sudo systemctl restart zawertun-cloudflared`.
- Backup: `sudo /opt/zawertun-host/scripts/backup.sh`.
- Service state: `cd /opt/zawertun-host && docker compose ps`.
- Telegram logs/status: `cd /opt/zawertun-host && docker compose logs --tail=100 telegram-bot`; start/stop with `docker compose --profile telegram up -d telegram-bot` / `docker compose stop telegram-bot`.

## PROJECT COLLABORATION DEPLOYMENT — 2026-09-29

- Project sharing is deployed. Owners can add existing accounts by username and grant project-level access to files, project lifecycle, terminal, logs, databases and SFTP. Project owners retain exclusive membership and project deletion controls; administrators retain the backend override.
- PostgreSQL `project_members` was created at backend startup with cascading foreign keys and JSONB permissions. Shared projects do not consume collaborators' project/storage quotas.
- Deployment changed only backend and Caddy images. Cloudflare Tunnel remained active; SSH, DNS, Caddy routing source, Docker networks and user project data were not edited.
- Backup before deployment: `/opt/zawertun-host/backups/project-collaboration-deploy-20260929/` (code archive, protected `.env` copy, and PostgreSQL dump).
- Verification: backend `/api/health` HTTP 200 (PostgreSQL, MariaDB, Docker and storage `ok`); member API without a session HTTP 401; public `https://host.zawertun.com` HTTP 200 and live frontend bundle includes sharing UI. User project `test.zawertun.com` HTTP 200.
- Local checks: backend TypeScript check passed, backend suite 85/85, frontend typecheck and production build passed.
- Existing `fdsfdfd` project record has status `running`, but its container is exited and its URL currently returns 502; this condition was observed during the deployment check and its container was not started. The `hello` project is not registered in production, so `hello.zawertun.com` returns 404.
- No disposable PostgreSQL staging instance was available; the additive migration was applied to production after backup and confirmed by querying `to_regclass('public.project_members')`.

## RECENT UPDATE — 2026-10-11

- Added a dashboard and sidebar donation button plus a public `/donate` page with BLIK phone transfer and copy action. The page explains that donors can send proof to the administrator on Telegram; Patreon remains absent by request.
- Project slugs now reject common profanity, hate terms and a curated list of political/public figure names, including simple hyphen/number evasions. Server-side validation remains authoritative.
- Updated the accepted terms version to `2026-10-11`; existing accounts will be asked to review and accept the revised terms again.
- Replaced dashboard activity with a curated `Ostatnie aktualizacje` list describing shipped features. Added an admin-only supporter badge control; each grant/revocation is audit logged, and the badge appears next to usernames in the panel and messenger. The PostgreSQL migration was applied and both new columns were confirmed present.
- Supporters now get a profile accent selector (mint, ocean or violet) and a highlighted account card. Admins can switch the platform-wide seasonal theme between standard, Halloween, winter holidays and Easter; it is stored in PostgreSQL, audit logged, and applied without overriding a supporter's chosen accent. Seasonal decoration adds falling autumn leaves, winter snowflakes or spring petals; Halloween adds rare witch, bat, raven, ghost and black-cat fly-bys. Brand logo and primary buttons keep the standard mint colors. Effects do not intercept clicks and are hidden for reduced-motion preferences.
- Production backups are stored under `/opt/zawertun-host/backups/` with `donation-slug-before-*`, `blik-page-before-*`, `supporter-badge-before-*`, `updates-dashboard-before-*` and `seasonal-theme-before-*` names. Only backend and Caddy were rebuilt/restarted. Public `/donate` and `test.zawertun.com` returned HTTP 200; `/api/health` reported all services healthy.
- The seasonal theme deployment on October 11 completed after the initial health request hit the brief container startup window: Caddy/backend are running, public `/api/health` and `/api/theme` both return HTTP 200, and `/api/theme` currently reports the stored Halloween theme.

- Seasonal polish: added rare raven, ghost and black-cat fly-bys to Halloween and explicitly preserved the standard mint brand mark and primary button colors.

- Halloween companion: a draggable black cat uses the walking animation from the user-provided `Cat_85_Animations.zip`, wanders gently around the viewport, can be moved with touch, pointer or arrow keys, pauses when grabbed, and respects reduced-motion settings. It only appears while the Halloween theme is active.

- The sprite cat is now larger (48 px) and occasionally blinks using its idle frames.

- Halloween cat update: doubled the displayed sprite to 96 px, constrained wandering/dragging to the viewport, and adjusted the movement bounds. The cat no longer blinks; its walking animation stays continuous.

- Removed the blinking effect at user request because it made the sprite appear to disappear briefly. The walking animation continues uninterrupted.

- The cat action menu exposes all 94 animation clips from the user-supplied sprite source. A frame-visibility map catches 219 transparent atlas frames and substitutes a visible walking frame, preventing the sprite from vanishing while actions play.

- The cat now reacts to pointer hover, clicks, dragging, and keyboard movement with matching animation clips, then returns to its walking loop.
- On desktop it stays clear of the fixed sidebar; while an interaction animation plays, the cat pauses its roaming so the pose remains easy to see. Short clips hold their last visible frame briefly, and the lift/pull poses loop while dragging.
- Chosen idle, sitting, resting, eating, and movement states now loop until another behavior is selected. One-shot gestures such as scratching return to that selected state; while walking, the cat occasionally makes a small spontaneous gesture.
- The Halloween cat can show light-hearted Polish roasts about projects on click and during occasional idle gestures. The speech bubble explicitly says these are jokes, not an automated quality or responsiveness audit.
- Project roasts now use sharper, more direct Polish jokes about messy CSS, ugly layouts, colors and suspected mobile responsiveness.
- One in four cat remarks can instead be the requested Russian line: “Ебать, ты валенок, как ты это вообще написал?”
- Cat remarks remain visible for eight seconds; repeating the same text restarts the display timer.
- Added exactly 100 more pointed Polish cat remarks without profanity. On the third cat click, it may show one random owned project in a deliberately non-functional delete prompt; pressing the button plays a short dance and reveals that the project is still safe. The button sends no request and cannot delete anything. The one-time counter is stored per account in this browser. The previously requested Russian line remains a separate 25% chance.
- The donation confirmation instructions now offer both Telegram and the same contact email shown on the Help page.
- PHP security update (2026-10-24): the PHP project image was rebuilt from `php:8.3.36-fpm-alpine` to address the PHP2Shell fixes. The running `bot` project now reports PHP 8.3.36; its files, network and resource limits were preserved. The previous container remains stopped under a backup name for rollback.
- Quotas updated (2026-10-25): existing accounts and new accounts now have a default maximum of 100 projects; the admin quota validator also accepts up to 100. The file manager accepts up to 500 files in one browser selection, uploads them sequentially, and keeps the existing 20 MB per-file limit.
