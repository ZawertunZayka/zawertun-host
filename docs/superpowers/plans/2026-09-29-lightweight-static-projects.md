# Lightweight Static Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users create static sites without a per-project container while preserving current Docker projects and keeping PHP containerized.

**Architecture:** Persist an explicit execution mode, defaulting old and omitted values to Docker. A static no-container project uses its existing quota-managed filesystem and an exact Caddy host route to a backend handler; the backend verifies Host and project state, then streams static bytes through the existing storage Unix socket, whose file access remains descriptor-relative and no-follow.

**Tech Stack:** Fastify, TypeScript, Drizzle/PostgreSQL, Caddyfile generation, Python `http.server` on Unix socket, React/Vite, Node test runner, Python unittest.

**Spec:** `docs/superpowers/specs/2026-09-29-lightweight-static-projects-design.md`

## Global Constraints

- Existing projects default to `execution_mode = docker` and require no runtime conversion.
- Lightweight mode is limited to `runtime = static`; PHP and server-side execution stay in per-project Docker containers.
- Lightweight mode has no Terminal, container logs, package installation, SFTP, or database creation in the first release.
- Caddy gets no project-data mount or storage socket; its only route for lightweight sites is to the backend.
- Static delivery is read-only and must validate exact Host ownership, enabled project state, filesystem path components, file type, and symlink safety.
- Existing per-account project and disk quotas continue to apply; lightweight projects do not consume the running-container cap.
- Do not change Cloudflare, DNS, Tunnel, firewall, SSH, container limits, or production services during local implementation and tests.
- `/root/zawertun-host` has no Git metadata; do not initialize a repository or claim commits were made.

## Review Focus

- A crafted Host or a valid project UUID paired with a different project hostname must not reveal files; test exact-host matching in the static delivery route.
- Traversal, percent-encoded traversal, symlink components, FIFOs and device nodes must not be served; test each rejection in the storage static-file handler.
- A `.php` file in a static project must be returned as inert content or rejected, never executed; test it cannot invoke a runtime.
- Disabled or deleting static projects must not remain publicly routed when Caddy reload fails; test route generation and lifecycle state behavior.
- Existing requests without `execution_mode` and pre-existing Docker project rows must preserve Docker behavior; test default parsing and the migration default.

---

### Task 1: Persist and validate project execution mode

**Files:**
- Modify: `apps/backend/src/schema.ts` — add the project mode field.
- Modify: `apps/backend/src/db.ts` — additive migration with a `docker` default for existing rows.
- Create: `apps/backend/src/executionMode.ts` — mode type and create-input normalization.
- Test: `apps/backend/test/executionMode.test.ts` — default, valid choices and invalid combinations.

**Interfaces:**
- Produces `type ExecutionMode = 'docker' | 'static'` and `normalizeExecutionMode(runtime: 'static' | 'php', input?: unknown): ExecutionMode`.
- `normalizeExecutionMode` defaults omitted input to `docker`, accepts `static` only with `runtime === 'static'`, and throws for unknown or incompatible values.

- [ ] **Step 1: Write failing tests** for omitted mode with Static and PHP (both return `docker`), explicit Docker Static/PHP (returns `docker`), explicit static mode with Static (returns `static`), static mode with PHP (throws), and unknown mode (throws).
- [ ] **Step 2: Run the focused test** with `cd apps/backend && node --import tsx --test test/executionMode.test.ts`; confirm the missing module/functions fail the tests.
- [ ] **Step 3: Implement the execution-mode helper** with the exact union and signature above; keep it independent of Fastify and database code.
- [ ] **Step 4: Add the Drizzle field and additive SQL migration**: `execution_mode text NOT NULL DEFAULT 'docker'`; do not rewrite or convert existing project rows.
- [ ] **Step 5: Run the focused test and TypeScript check** with `cd apps/backend && node --import tsx --test test/executionMode.test.ts && npm run check`; expect all mode cases to pass and no TypeScript errors.

### Task 2: Add safe static file serving to the storage service

**Files:**
- Modify: `scripts/storage.py` — add a GET-only public static request path on the existing Unix server and safe fd-relative file opening.
- Test: `tests/test_storage.py` — exercise static response resolution using temporary directories and mocked handler I/O where needed.

**Interfaces:**
- Produces `open_static_file(root: pathlib.Path, request_path: str) -> tuple[int, str, int]`, returning an open regular-file descriptor, bounded MIME type, and byte length; caller owns and closes the descriptor.
- The HTTP handler accepts `/public/<uuid>/<path>` only on the existing Unix socket, maps the UUID through the existing `location()` function, confirms the project root is mounted, and streams the returned descriptor without loading the full file into memory.
- Root and directory requests resolve to `index.html`. Only `GET` and `HEAD` are allowed. PHP content is never interpreted; MIME selection uses a bounded mapping and `X-Content-Type-Options: nosniff`.

- [ ] **Step 1: Write failing storage tests** for a regular HTML file, root `index.html`, a nested asset, missing file, PHP bytes remaining inert, symlink in the root, symlink in a parent component, `../`, percent-encoded traversal, FIFO, unknown extension, and HEAD content length without a body.
- [ ] **Step 2: Run `python3 -m unittest tests.test_storage`** from the repository root and confirm the new static-open/HTTP tests fail before implementation.
- [ ] **Step 3: Implement `open_static_file(root, request_path)`** using percent-decoding exactly once, the existing `parts()` path validator, directory-fd traversal with `O_DIRECTORY | O_NOFOLLOW`, final `O_NOFOLLOW | O_NONBLOCK`, and `fstat` regular-file validation. Return 404 for missing/invalid entries without exposing OS paths.
- [ ] **Step 4: Implement Unix-socket `do_GET` and `do_HEAD`** for `/public/<uuid>/<path>`; stream the descriptor in bounded chunks, emit the mapped MIME, exact content length, and `nosniff`, and return 405 for all other methods.
- [ ] **Step 5: Run `python3 -m unittest tests.test_storage`**; expect all existing storage tests and the static-serving tests to pass.

### Task 3: Route lightweight projects through backend and preserve lifecycle isolation

**Files:**
- Create: `apps/backend/src/staticDelivery.ts` — exact Host/project checks and streaming proxy to the storage Unix socket.
- Create: `apps/backend/src/projectProxy.ts` — pure generation of a Docker or lightweight static project site block.
- Modify: `apps/backend/src/runtime.ts` — include mode/status in the generated route set; reverse proxy lightweight project hosts to backend static handler while preserving current Docker routes.
- Modify: `apps/backend/src/routes.ts` — create/list/detail/start/stop/restart/delete behavior and rejection of unsupported container-only endpoints.
- Modify: `apps/backend/src/db.ts` — ensure the migration is invoked by the existing startup migration.
- Test: `apps/backend/test/staticDelivery.test.ts` — test host/project and enabled-state decisions with injected lookup and storage transport.
- Test: `apps/backend/test/projectProxy.test.ts` — test Docker/static/stopped site blocks.
- Test: `apps/backend/test/projectExecution.test.ts` — test create/lifecycle/deletion branching with injected dependencies or extracted pure lifecycle decisions.

**Interfaces:**
- `staticDelivery.ts` produces `normalizeRequestHost(host: string): string | null` and `serveStaticProjectFile(project, requestHost, relativePath, storageTransport, reply): Promise<void>`; it serves only when the normalized Host exactly equals `${project.slug}.${config.BASE_DOMAIN}`, and the row is `runtime='static'`, `execution_mode='static'`, and `status='running'`.
- `projectProxy.ts` produces `projectProxySite(project, baseDomain): string | null`; it preserves the current exact-host route for all non-deleting Docker projects, returns a rewrite to `/_public/<id>{uri}` plus backend proxy only for running lightweight projects, and returns `null` for deleting projects or stopped lightweight projects.
- Caddy routes lightweight hostnames to a rewritten backend path `/_public/<project-id>/<original-path>`; Docker-mode routes remain `reverse_proxy zh-p-<id>:8080`; the catch-all remains 404.
- Existing create requests without a mode use Docker. Lightweight creation allocates/writes storage and registers the domain, skips `runningSlot()` and `createRuntime()`, then reloads the proxy.
- Lightweight start/stop updates only stored state and proxy configuration. Delete skips project runtime/network/SFTP Docker operations for lightweight rows while retaining storage archive, database cleanup safeguards, domain cleanup, and proxy reload. Container-only operations return 409 for lightweight rows.
- Project list, detail and admin responses use persisted status for lightweight rows and inspect containers only for Docker rows.
- Database GET/POST, terminal, logs, packages and SFTP return 409 for lightweight rows before accessing Docker or database credentials.

- [ ] **Step 1: Write failing `staticDelivery` tests** proving the exact project Host serves, another slug Host returns 404, a mismatched UUID/Host returns 404, a disabled project returns 404, Docker/PHP rows return 404, and `X-Forwarded-Host` cannot override the actual Host.
- [ ] **Step 2: Run `cd apps/backend && node --import tsx --test test/staticDelivery.test.ts`** and confirm the missing module/handler causes the tests to fail.
- [ ] **Step 3: Implement the static backend handler** with an injected storage transport over `socketPath: '/run/zawertun-storage/storage.sock'`; use only the database project row and validated Host, forward bytes as a stream, and map storage 404/405/errors to bounded responses.
- [ ] **Step 4: Write failing `projectProxy` tests** proving Docker projects retain their current reverse-proxy route, running lightweight projects rewrite to `/_public/<id>{uri}` and proxy to backend, stopped lightweight projects and deleting projects produce no route.
- [ ] **Step 5: Implement `projectProxySite(project, baseDomain)`** in a pure module with exact-host routes and no route for disabled projects.
- [ ] **Step 6: Write failing lifecycle tests** asserting that static project create/start/stop/delete never invoke runtime creation, running-slot checks, container inspect/remove, while Docker mode keeps the existing calls.
- [ ] **Step 7: Add project-row parsing and migration-backed mode persistence**; include `execution_mode` in list/detail/admin responses and use stored status for static rows instead of `inspect()` returning `missing`.
- [ ] **Step 8: Update route generation and lifecycle branches** to use the helper interfaces. Creation must not return success when route reload fails; stop disables the static route and start restores it only after a valid Caddy reload.
- [ ] **Step 9: Reject lightweight use of terminal, logs, packages, SFTP and database GET/POST routes** with a consistent 409 response before Docker or credential access; keep existing Docker projects on the existing behavior.
- [ ] **Step 10: Run `cd apps/backend && node --import tsx --test test/staticDelivery.test.ts test/projectProxy.test.ts test/projectExecution.test.ts && npm run check`**; expect host isolation, generated routes, lifecycle branches, and types to pass.

### Task 4: Add hosting-mode choice and mode-aware project controls

**Files:**
- Modify: `apps/frontend/src/main.tsx` — mode choice in create flow, project mode labels and controls, unsupported tool presentation.
- Modify: `apps/frontend/src/style.css` — compact accessible radio-card styling and responsive behavior.
- Test: `tests/frontend.test.ts` — add pure mode-label/availability assertions using an extracted lightweight helper if needed.

**Interfaces:**
- Create-project request adds `execution_mode` with values `docker` or `static`; the `static` option is enabled only when runtime is Static.
- The interface explains in Polish that lightweight mode serves HTML/CSS/JS and has no PHP, terminal, SFTP, container logs, package installation, or databases.
- Project overview and card identify `Bez kontenera · Static`; Terminal, Logs, SFTP, Packages and database creation are not offered for lightweight projects. File management, Open, Start/Stop and Delete remain available.

- [ ] **Step 1: Add failing frontend helper tests** for visible mode labels and feature availability: Docker Static/PHP has container tools; lightweight Static has files/open/start/stop/delete only; PHP disables lightweight choice.
- [ ] **Step 2: Run `cd apps/backend && node --import tsx --test ../../tests/frontend.test.ts`** and confirm those new assertions fail before adding the helper.
- [ ] **Step 3: Implement the mode metadata helper and create-form controls** using the existing React components and Polish labels; default the form to Docker and set `execution_mode=static` only after the user selects lightweight Static.
- [ ] **Step 4: Render mode-aware project details and hide unsupported container tools** while keeping direct API authorization on the backend as the security boundary.
- [ ] **Step 5: Run `cd apps/frontend && npm run typecheck && npm run build`, then `cd apps/backend && node --import tsx --test ../../tests/frontend.test.ts`**; expect the build and all mode-choice tests to pass.

### Task 5: End-to-end regression and deployment readiness checks

**Files:**
- Modify: `tests/integration.mjs` — add isolated-mode API coverage only if the harness runs against a disposable test environment.
- Modify: `docs/DESIGN.md` or add `docs/STATIC_HOSTING.md` — describe resource behavior and features unavailable without a per-project container.

**Interfaces:**
- Existing integration tests must keep using omitted `execution_mode` to prove backward-compatible Docker defaulting.
- Static mode integration tests use a disposable database/storage fixture; never create test projects in the live customer environment.

- [ ] **Step 1: Add isolated API tests** for static project creation, project URL through an injected Host, owner file-manager access, other-user access rejection, start/stop route availability, unsupported API operations returning 409, and deletion clearing only that static route.
- [ ] **Step 2: Run the Python storage suite, focused backend tests, existing backend suite, security suite, frontend suite, and TypeScript/build checks** from their package roots; record any environment-dependent test that cannot run without production services.
- [ ] **Step 3: Validate `docker compose config`** with the current environment and verify no port, network, mount-propagation, or service changes were introduced for this feature.
- [ ] **Step 4: Review the generated Caddyfile in a disposable configuration**: lightweight exact host reaches backend static handler, Docker exact host still reaches its container, stopped/unknown hosts get 404, and panel/phpMyAdmin special routes remain in their current order.
- [ ] **Step 5: Document deployment as a separate gated operation** requiring backups, staging validation, and explicit confirmation before replacing/restarting production Caddy/backend containers; do not perform production deployment in this implementation stage.
