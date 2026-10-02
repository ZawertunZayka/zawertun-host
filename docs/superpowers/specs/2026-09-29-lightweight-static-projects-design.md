# Zawertun Host — Lightweight Static Projects Without Per-Project Containers

## Goal

Let a user choose whether a new project uses the existing isolated Docker runtime or is hosted as a lightweight static site without a per-project container. This mode is intended to increase the number of low-resource HTML/CSS/JS projects that can be served. PHP projects remain containerized.

## Constraints and current implementation

- Existing projects and their routes must continue working without migration or runtime conversion.
- The Docker mode remains the default and preserves its current terminal, container logs, package installation, and isolation behavior.
- The lightweight mode supports only static HTML/CSS/JS. It does not execute PHP or arbitrary server-side code, provide a project shell, or install packages.
- User files are stored in per-project loop-mounted filesystems under `/opt/zawertun-host/data/projects/<uuid>` and are accessed through the root-owned Unix-socket storage service. The storage service uses descriptor-relative operations and `O_NOFOLLOW`; ZIP extraction rejects symlinks and special files.
- Caddy currently has no project-data mount. Adding a shared filesystem mount would require mount-propagation changes and could expose data through symlink handling, so the implementation must not use that shortcut.
- Existing file manager authorization and path validation remain backend enforced. Docker socket, host paths, or host shell are never exposed to users.

## User experience

The create-project form will ask for a hosting mode:

1. **Kontener Docker** — current isolated runtime; selectable for Static and PHP.
2. **Hosting statyczny bez kontenera** — selectable only with Static HTML/CSS/JS.

The form explains in Polish that lightweight hosting serves files only and has no Terminal, container logs, PHP, or package installation. It displays the project's storage allocation but does not invent a RAM allocation. Existing projects show their stored mode. Container-specific controls are hidden or shown as unavailable in lightweight mode; file management and website access remain available.

## Data model and API

- Add a non-null `execution_mode` field to `projects`, with default `docker` so all existing rows preserve behavior. Supported values are `docker` and `static`.
- Reject `execution_mode=static` unless `runtime=static`. Reject unknown values. Continue accepting existing create requests that omit the new field by defaulting to Docker.
- Project listing/detail responses include the persisted execution mode.
- Existing ownership validation is unchanged.

## Static delivery architecture

- Docker projects continue to receive generated exact-host Caddy reverse-proxy blocks to their project container.
- Lightweight projects receive an exact-host Caddy route to a public-static handler in the backend. The handler matches the normalized request Host against the project's stored hostname and checks that the project is enabled, static, and in lightweight mode before serving anything.
- The backend proxies the file request to a new GET handler on the existing storage service's Unix socket. Caddy receives no storage socket or project filesystem mount. The storage service maps the validated project UUID to its existing project filesystem and serves only regular files. It resolves every path component relative to directory file descriptors with no-follow semantics, rejects traversal and symlinks, and returns directory index files (`index.html`) only. It never executes `.php` or other server-side files. Missing files and unsupported methods return 404/405.
- MIME types are selected from a bounded safe mapping; unknown types use `application/octet-stream` with `X-Content-Type-Options: nosniff`. Responses do not reveal host paths or other project identifiers.
- Caddy's catch-all remains 404. A project route is generated only from the database row's unique slug and persisted execution mode. Unknown hosts cannot select an arbitrary project.
- Static delivery is read-only. Upload, edit, rename, and delete continue through the existing owner-checked backend/storage API.

## Lifecycle, quotas, and unsupported actions

- Lightweight creation allocates the same quota-managed project filesystem, writes the same static welcome page, creates the existing project/domain records, and atomically reloads Caddy. It does not call `runningSlot`, `createRuntime`, or create a per-project runtime container.
- Start and stop for lightweight projects update the project's enabled/disabled routing state and reload Caddy; restart is either omitted or treated as route refresh. It must never attempt Docker operations for the project.
- Deletion skips project container and network removal for lightweight mode but still removes databases, SFTP resources if present, archives the project filesystem, and reloads the proxy. Existing Docker cleanup remains unchanged.
- Lightweight projects do not consume the global running-container cap. Existing account project and storage quotas still apply.
- Database creation remains available only if explicitly supported by product policy; for the first release it is disabled for lightweight static projects because no application runtime can consume those credentials. Existing project databases are unaffected.
- Terminal, container logs, additional packages, and SFTP are unavailable for the lightweight mode in this first release. UI and API must communicate this clearly; the backend rejects unsupported container-only operations rather than relying on hidden buttons.

## Security and failure handling

- Never trust `Host`, `X-Forwarded-Host`, UUID, or path values without matching them to an enabled database project row.
- Route generation validates slugs and modes, writes a temporary Caddyfile, validates it, atomically replaces the active file, and signals Caddy only after validation. A failed config validation leaves the prior configuration active.
- The storage HTTP handler is reachable only through the existing Unix socket already mounted into the backend. It does not bind a TCP port. Caddy continues to reach only the backend over the private Docker network. The storage service's existing private JSON API remains available to the backend.
- Symlinks, device nodes, FIFOs, traversal paths, and non-regular files are never served. A failed storage request returns a bounded generic response and does not leak filesystem errors.
- If Caddy reload fails during creation/deletion or state change, the API reports failure and keeps project state consistent with the last valid routing config; it must not claim that the site is live when it is not.

## Tests and acceptance

- Unit tests cover defaulting old requests to Docker, valid static no-container selection, rejecting PHP without Docker, and rejecting unknown modes.
- Storage service tests cover index.html, normal static content, missing paths, traversal, symlink escape, special files, PHP non-execution, MIME/nosniff, and unsupported methods.
- Routing tests cover Docker reverse proxy, lightweight static handler routing, disabled projects, duplicate/invalid slug, and unknown host 404.
- Lifecycle tests prove lightweight create/start/stop/delete do not call Docker runtime creation, container inspection, or container removal; Docker-mode behavior remains covered.
- Frontend tests cover the two choices, PHP restricting lightweight mode, and mode-specific unavailable actions.
- Run backend tests, security tests, TypeScript check, frontend tests/build, Python storage tests, and Compose config validation. Do not perform load testing on production.
- Deployment requires a backup and staging validation. Do not recreate Caddy or modify production routes until local tests prove the Unix-socket delivery path and deployment impact is reviewed.

## Scope exclusions

- PHP without a per-project container.
- Shared PHP-FPM pools, user-level Unix accounts, or changing host permissions.
- Changing existing projects from one mode to another.
- Removing Docker from the platform itself; the platform continues using Docker for its services and isolated projects.
- Changing Cloudflare, DNS, Tunnel, firewall, SSH, or project-container resource limits.
