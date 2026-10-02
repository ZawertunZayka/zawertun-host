# Net2FTP Project Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an on-demand, sandboxed Net2FTP iframe that can manage files only in the selected Docker project's SFTP jail.

**Architecture:** Pin and audit Net2FTP 1.4b. For each active use, run a hardened Net2FTP container and locked SFTP credential on a private project network. A minimal gateway bridges that network to a separate per-project ingress network; Caddy performs backend `forward_auth` and only reaches the gateway. The panel session cookie never reaches Net2FTP, which runs inside a sandboxed iframe.

**Tech Stack:** TypeScript, Fastify, Drizzle, Dockerode, OpenSSH internal-sftp, Caddy, Nginx gateway, PHP/Net2FTP 1.4b, Node test runner, disposable Docker Compose integration tests.

**Spec:** `docs/superpowers/specs/2026-09-29-net2ftp-project-isolation-design.md`

## Global Constraints

- Net2FTP starts only on demand, at most one instance per project, and never starts automatically with the platform.
- Existing SFTP public-key access and loopback-only host mapping remain unchanged.
- Net2FTP gets no Docker socket, project bind mount, host port, host shell, access to Caddy/backend directly, or access to another project's SFTP.
- Net2FTP is only available in an iframe using `sandbox="allow-scripts allow-forms allow-downloads"`; never add `allow-same-origin`, `allow-top-navigation`, or `allow-popups`.
- Caddy `forward_auth` rechecks platform session and `sftp` permission on every request; only `ZHNet2Ftp` reaches the upstream.
- Arbitrary destinations and archive extraction stay disabled unless the artifact and extraction behavior pass the stated audit/tests.
- No changes to Cloudflare, DNS, Tunnel, host firewall, SSH, or production services during local implementation and testing.
- This workspace has no Git repository; do not initialize one or use GitHub as part of this work.

## Review Focus

- Permission revocation while iframe is open must deny the next request; Task 4 pins this behavior.
- A project ID, upstream, port, hostname, cookie, or forwarded-header spoof must not select another project; Tasks 4–6 cover these inputs.
- A compromised Net2FTP process must not reach Caddy, backend, or other services; Task 6 proves network reachability in both directions.
- Browser code in the iframe must not read the panel DOM, open a popup, navigate the top window, or read panel API responses; Task 7 checks sandbox/CSP behavior.
- Partial create/start failure and stop/delete must remove only that project's containers, networks, and secret; Tasks 4 and 6 test cleanup/rollback.

---

### Task 1: Pin and audit the Net2FTP source artifact

**Files:**
- Create: `docker/net2ftp/SOURCE.md`
- Create: `apps/backend/src/net2ftpArtifact.ts`
- Test: `apps/backend/test/net2ftpArtifact.test.ts`

**Interfaces:**
- `verifyNet2FtpArtifact(metadata: Net2FtpArtifactMetadata): boolean` compares exact release and SHA-256 against the checked-in manifest.
- Audited input: `/tmp/net2ftp-v1.4.zip`, SHA-256 `5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12`.

- [ ] **Step 1: Write failing artifact verification tests**

Test acceptance of the exact 1.4b archive checksum and rejection of a changed checksum, version, or policy that allows `ALL` servers/ports.

- [ ] **Step 2: Run focused tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP artifact' test/net2ftpArtifact.test.ts`
Expected: FAIL because the verifier/manifest do not exist.

- [ ] **Step 3: Audit and record the artifact**

Review PHP dependencies, SFTP password call, destination/port authorization, archive extraction, symlink/traversal handling, temp directory location, logging, and inline script requirements. Record source URL, release, checksum, and findings in `docker/net2ftp/SOURCE.md`. Do not vendor or execute source until audit is complete. If a server-side code-execution or cross-project risk cannot be contained, stop and report the blocker.

- [ ] **Step 4: Implement the verifier and record the pinned manifest**

Implement `verifyNet2FtpArtifact` against the exact release/checksum above. Keep the source as data until the build task consumes it; never run archive-provided scripts during verification.

- [ ] **Step 5: Verify artifact tests**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP artifact' test/net2ftpArtifact.test.ts`
Expected: PASS for the pinned archive and FAIL for modified metadata.

### Task 2: Add a project-scoped SFTP credential and private network

**Files:**
- Modify: `docker/sftp/Dockerfile`
- Modify: `docker/sftp/sshd_config`
- Modify: `docker/sftp/start.sh`
- Create: `apps/backend/src/net2ftpCredentials.ts`
- Modify: `apps/backend/src/runtime.ts`
- Create: `apps/backend/test/net2ftpCredentials.test.ts`

**Interfaces:**
- `createNet2FtpCredential(): string` creates a 256-bit random credential; the caller writes it only to a per-project Docker secret volume and never logs, returns, or persists it in PostgreSQL or environment variables.
- `createNet2FtpNetworks(projectId: string): Promise<{ privateName: string; ingressName: string }>` returns `zh-n2f-<uuid>` and `zh-n2f-in-<uuid>` after UUID validation; both networks are Docker-internal and label-scoped to the project.
- Existing SFTP setup continues accepting the current user public key and keeps its loopback host binding.

- [ ] **Step 1: Write failing credential/network tests**

Test credential entropy and uniqueness, UUID-only network names, both networks marked internal, and rejection of invalid project IDs before any Docker call.

- [ ] **Step 2: Run focused tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP credential|Net2FTP networks' test/net2ftpCredentials.test.ts`
Expected: FAIL because the helpers do not exist.

- [ ] **Step 3: Implement the random credential and safe network-name helpers**

Use `randomBytes(32)`. Do not store its plaintext in PostgreSQL or Docker environment variables. Network labels must include the exact project UUID.

- [ ] **Step 4: Extend the per-project SFTP service**

Add a locked SFTP-only password credential within the project SFTP container, with `ForceCommand internal-sftp`, the existing `/srv` chroot, no shell/TTY/forwarding, and no new host-published port. Keep public-key login working. Put the password in a secret volume/file only. Attach SFTP to its existing network and the project's private Net2FTP network.

- [ ] **Step 5: Verify credential and existing SFTP behavior**

Run: `cd apps/backend && npm test`; `python3 tests/test_storage.py`.
Expected: public-key SFTP and storage tests still pass; password authentication succeeds only inside the project network and cannot open a shell or forward ports.

### Task 3: Build the hardened Net2FTP and one-project gateway images

**Files:**
- Create: `docker/net2ftp/Dockerfile`
- Create: `docker/net2ftp/php.ini`
- Create: `docker/net2ftp/entrypoint.sh`
- Create: `docker/net2ftp/settings.inc.php`
- Create: `docker/net2ftp/settings_authorizations.inc.php`
- Create: `docker/net2ftp-gateway/Dockerfile`
- Create: `docker/net2ftp-gateway/nginx.conf.template`
- Create: `docker/net2ftp-gateway/entrypoint.sh`
- Test: `apps/backend/test/net2ftpArtifact.test.ts`

**Interfaces:**
- Net2FTP listens only on container port `8080`; image user is unprivileged; limits are 96 MiB RAM, 0.25 CPU, 48 PIDs, and 16 MiB tmpfs.
- Gateway is a fixed reverse proxy with 16 MiB RAM, 0.1 CPU, and 24 PIDs. It connects to the Net2FTP upstream only over the private project network, listens only on its ingress-network interface, and has no Docker socket or secrets.
- Net2FTP configuration fixes one internal SFTP hostname and port `2222`; arbitrary servers/protocols and ZIP/TAR extraction are disabled.

- [ ] **Step 1: Add failing image/config policy tests**

Test that images do not run as root, cannot change to root at runtime, have no embedded secret, allow only the single project SFTP target/port, disable archive extraction, set a unique `ZHNet2Ftp` cookie name, and do not bind a gateway listener on its private interface.

- [ ] **Step 2: Run focused tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP image policy' test/net2ftpArtifact.test.ts`
Expected: FAIL until the images/config exist.

- [ ] **Step 3: Build the pinned Net2FTP image**

Use only the artifact verified by Task 1. Apply documented hardening patches, disable archive extraction, put temp/session data on bounded tmpfs, and configure secure/HttpOnly/SameSite session cookies scoped to `/_net2ftp/<project-id>/`. Use strict CSP-compatible assets; do not add `unsafe-eval` or script `unsafe-inline`.

- [ ] **Step 4: Build the gateway image**

Use a minimal unprivileged Nginx image. Its template accepts only a validated project-local Net2FTP upstream and strips `__Host-zh`, `Authorization`, `Origin`, and client-supplied `X-Forwarded-*`/project headers. The entrypoint discovers the ingress interface address and binds only there; it listens on no port on the private interface.

- [ ] **Step 5: Build and inspect both images**

Run: `docker build -t zawertun/net2ftp:local docker/net2ftp`; `docker build -t zawertun/net2ftp-gateway:local docker/net2ftp-gateway`; `docker image inspect zawertun/net2ftp:local zawertun/net2ftp-gateway:local`.
Expected: both builds succeed; configured users are non-root; image config contains no project credentials or Docker socket.

### Task 4: Implement runtime lifecycle and permission-checked API

**Files:**
- Create: `apps/backend/src/net2ftp.ts`
- Create: `apps/backend/src/net2ftpAccess.ts`
- Create: `apps/backend/test/net2ftpAccess.test.ts`
- Modify: `apps/backend/src/routes.ts`
- Modify: `apps/backend/src/runtime.ts`
- Modify: `apps/backend/src/accountAdminRuntime.ts` if needed for account-disable cleanup

**Interfaces:**
- `authorizeNet2Ftp(input: { project: AccessProject|null; actorId: string; actorRole: string; membershipPermissions: unknown|null }): ProjectAccess|null` reuses `resolveProjectAccess` and requires `sftp`.
- `ensureNet2Ftp(project: ProjectRecord): Promise<{ path: string }>` idempotently creates/starts Net2FTP, its gateway, two internal networks, and secret volume; returns no secret or container ID.
- `stopNet2Ftp(projectId: string): Promise<void>` removes only resources labeled with that project UUID and rotates/removes the credential.
- API: `POST /api/projects/:id/net2ftp` starts; `DELETE /api/projects/:id/net2ftp` stops; `GET /api/projects/:id/net2ftp/authorize` is Caddy forward-auth only.

- [ ] **Step 1: Write failing authorization and lifecycle tests**

Test owner/admin/member with `sftp` allow; unrelated member, disabled account, static project, stopped project, and missing SFTP deny. Test permission revocation denies the next request. Test idempotent start and cleanup after any partial Docker failure. Assert API responses contain no password, mount path, network name, or container ID.

- [ ] **Step 2: Run focused tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP authorization|Net2FTP lifecycle' test/net2ftpAccess.test.ts`
Expected: FAIL because helpers/routes do not exist.

- [ ] **Step 3: Implement `authorizeNet2Ftp` with existing project access rules**

Reuse `owned(req,'sftp')`/`resolveProjectAccess`; do not introduce a second permission model. Return a bodyless allow response for Caddy and a generic deny status otherwise.

- [ ] **Step 4: Implement the runtime builder and endpoints**

Create the private project network with only Net2FTP, SFTP, and gateway's private interface. Create a separate per-project internal ingress network with only Caddy and that gateway. Bind gateway only to ingress interface, and have Caddy never join the private project network. Configure resource limits exactly as Task 3. Use `exclusive` around mutations. Start Net2FTP only when requested; project start does not start it automatically. Project stop/delete, account disable, and explicit stop remove Net2FTP resources and secrets.

- [ ] **Step 5: Verify focused API and rollback tests**

Run: `cd apps/backend && npm test`
Expected: PASS; old SFTP and project lifecycle behavior remains covered by existing tests.

### Task 5: Add Caddy forward-auth route and scoped iframe response headers

**Files:**
- Create: `apps/backend/src/net2ftpProxy.ts`
- Create: `apps/backend/test/net2ftpProxy.test.ts`
- Modify: `apps/backend/src/runtime.ts`

**Interfaces:**
- `net2FtpProxySite(projectId: string): string|null` accepts only a valid UUID and emits `/_net2ftp/<project-id>/*` to that project's gateway.
- Every request performs Caddy `forward_auth` to `GET /api/projects/<project-id>/net2ftp/authorize`.
- The Net2FTP response path replaces global frame-deny headers only for this route: X-Frame-Options allows same-origin framing; CSP uses `frame-ancestors 'self'`, strict scripts, and sandbox without `allow-same-origin`.
- Upstream cookie allowlist is only `ZHNet2Ftp`; no platform cookie/authorization/client-provided forwarding headers are sent to gateway or Net2FTP.

- [ ] **Step 1: Write failing route/header tests**

Assert invalid UUID produces no route; valid route contains forward-auth and exact gateway upstream; upstream headers never include `__Host-zh`, `Authorization`, `Origin`, or client-forwarded/project headers; global frame policy is overridden only on Net2FTP path; stale routes and ingress networks are removed after stop/delete.

- [ ] **Step 2: Run route tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP proxy' test/net2ftpProxy.test.ts`
Expected: FAIL until route builder and dynamic config integration exist.

- [ ] **Step 3: Implement route generation and network attachment**

Have `reloadProxy()` list only active, project-labeled Net2FTP runtimes, attach Caddy only to their ingress networks, generate exact UUID routes, and validate a temporary Caddyfile before atomically replacing the active file. Keep existing dashboard, user-site, database, adminer, and catch-all routes unchanged.

- [ ] **Step 4: Verify Caddy syntax and rollback behavior**

Run in disposable Compose: `docker exec zh-caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`.
Expected: valid route passes; malformed fixture leaves the previous active file unchanged.

- [ ] **Step 5: Verify header and route tests**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP proxy' test/net2ftpProxy.test.ts`
Expected: PASS with platform cookies absent from upstream capture.

### Task 6: Add the Net2FTP action and sandboxed iframe to the SFTP screen

**Files:**
- Modify: `apps/frontend/src/main.tsx`
- Modify: `apps/frontend/src/style.css`
- Modify: `tests/frontend.test.ts`

**Interfaces:**
- The existing `Sftp` component gets `busy` state and uses `api('/projects/:id/net2ftp','POST')` plus `/_net2ftp/:id/`.
- Button is visible only for Docker projects where `canShowProjectAction(project,'sftp')` is true.
- Iframe uses exactly `sandbox="allow-scripts allow-forms allow-downloads"`, `referrerPolicy="no-referrer"`, a descriptive Polish title, and no new-tab link.

- [ ] **Step 1: Read and apply `zawertun-professional-ui` before UI edits**

Preserve Zawertun visual tokens, Polish language, themes, focus visibility, responsive layout, and loading/error states.

- [ ] **Step 2: Add failing UI behavior tests**

Assert the action requires an authorized Docker SFTP project, shows an accessible `Uruchamianie…` state, embeds the exact sandbox flags after success, renders a human-readable failure, and never creates a top-level link or includes secrets in a URL.

- [ ] **Step 3: Run focused frontend tests and confirm failure**

Run: `cd apps/backend && node --import tsx --test --test-name-pattern='Net2FTP UI' ../../tests/frontend.test.ts`
Expected: FAIL because the action/iframe do not exist.

- [ ] **Step 4: Implement the SFTP action and iframe states**

Add labelled button, bounded loading state, sandboxed iframe, and toast/error text. Do not use `alert()`; do not change backend permissions or existing SFTP key flow.

- [ ] **Step 5: Verify UI and build**

Run: `cd apps/backend && npm test`; `cd apps/frontend && npm run typecheck && npm run build`.
Expected: PASS with keyboard focus and mobile layout intact.

### Task 7: Prove isolation, iframe policy, and compatibility in a disposable stack

**Files:**
- Create: `tests/net2ftp/compose.yaml`
- Create: `tests/net2ftp.integration.mjs`
- Create: `docs/NET2FTP.md`

**Interfaces:**
- Disposable fixture uses two synthetic project IDs, two isolated SFTP/Net2FTP/gateway groups, unique internal network names, throwaway credentials, and no production network/secret/database.

- [ ] **Step 1: Write failing security integration tests**

Test own-project list/upload/edit/download/delete; deny cross-project SFTP, cross-project route IDs, arbitrary host/port, localhost metadata, and internet egress. Verify Net2FTP cannot reach Caddy/backend/gateway ingress/other project networks; platform cookie never reaches upstream; iframe cannot access parent DOM, read panel API, open popups, or navigate top-level; `Origin: null` cannot mutate backend. Verify resource limits, no published ports/socket/mount, and cleanup after stop/delete/startup failure.

- [ ] **Step 2: Run test and confirm failure before implementation**

Run: `node tests/net2ftp.integration.mjs`
Expected: FAIL only on missing feature assertions; it must not contact production services.

- [ ] **Step 3: Implement the disposable fixture and browser test harness**

Use internal Docker networks only, no external internet, no host ports, and no production data. The browser test may use an already-installed browser driver; do not add a large UI library solely for this check.

- [ ] **Step 4: Run focused integration/security checks**

Run: `node tests/net2ftp.integration.mjs`.
Expected: own-project actions succeed; all other-project, host/control-plane, cookie, origin, and browser-escape probes fail safely.

- [ ] **Step 5: Run the existing suite and record a local-only status**

Run: `cd apps/backend && npm run check && npm test`; `cd apps/frontend && npm run typecheck && npm run build`; `python3 tests/test_storage.py`; `docker compose config --quiet`.
Expected: all existing and new checks pass. Record source checksum, exact test results, resource caps, remaining risks, and `NOT DEPLOYED` in `docs/NET2FTP.md`.

## Self-review

- Spec coverage: artifact audit and patch decision Task 1; SFTP credential/private networks Task 2; fixed server allowlist/CSP-compatible Net2FTP/gateway Task 3; owner/member permissions and lifecycle cleanup Task 4; Caddy ingress/auth/cookie/header isolation Task 5; SFTP action and iframe Task 6; network/browser/existing-function validation Task 7.
- Each review-focus risk maps to tests in its owning task: permission revocation (4/7), spoofed identifiers/routing (4/5/7), platform-cookie isolation (5/7), compromise network reachability (7), partial failure cleanup (4/7).
- The browser-sandbox requirement is a release gate; no task may weaken it to make legacy Net2FTP work.
- Production deployment, Cloudflare/DNS changes, and host firewall changes are deliberately absent from the plan.
- This directory is not a Git repository; there are no commit steps. Do not initialize Git or use GitHub.
