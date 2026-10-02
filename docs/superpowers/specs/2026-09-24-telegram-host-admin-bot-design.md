# Zawertun Host Telegram administration bot

**Status:** design for user review  
**Scope:** first release; Host account administration and failed-login alerts  
**Out of scope:** finance operations or transaction access in Skarbnik, shell access, general Docker controls, and public Telegram webhooks

## Agreed outcome

The owner wants to administer Zawertun Host from Telegram using only their own Telegram account, including permanent and timed account bans. A ban must immediately revoke access and stop that user's project and SFTP containers. Expiring or lifting a ban must not restart anything automatically. The bot must notify the owner about failed login attempts in both Zawertun Host and the Skarbnik panel at `zawertun.com`. The first release does not manage Skarbnik finances.

## Existing system constraints

- Host is a Fastify/TypeScript service with PostgreSQL/Drizzle. Login sessions are stored in PostgreSQL. The backend already has an admin API and can stop project and SFTP containers.
- The backend alone has Docker socket access. SFTP is a separate sidecar per project.
- Compose has an internal `control` network and an outbound `egress` network. Host's backend currently has no outbound network requirement.
- Skarbnik is a PHP application with a shared administrator login rather than per-person accounts. Its failed-login throttling currently stores aggregate attempts keyed by a hashed client address. Its finance features remain outside this bot.
- No Telegram owner ID or BotFather token has been supplied. The feature can be implemented without these values, but cannot be activated until the owner configures them locally.

## Architecture

Run a dedicated, small `telegram-bot` Compose service using Telegram long polling. It exposes no listening port and receives no Docker socket, database credentials, project mounts, or host shell. It joins a dedicated bot network shared only with the backend; that network provides outbound Telegram access. The backend joins that network in addition to its existing control network. Bot-to-backend calls use a narrow internal API authenticated by a high-entropy service secret from `.env`; the bot is not granted access to user-facing admin routes. The backend validates every requested action and remains the only component that can read platform data or control containers.

The bot accepts commands only in a private chat whose Telegram numeric user ID exactly matches `TELEGRAM_OWNER_ID`. It checks authorization on every update, including callbacks and retries, and does not respond with useful command details to other users. The bot token, owner ID, and internal API secret are environment configuration, excluded from Git. There are no webhook routes or public ports.

### Host administration API

Add a private backend API surface for the bot, separate from browser-session routes. It supports only:

- list/search users and inspect one user's account, projects, and current ban state;
- apply or lift a permanent or time-limited ban;
- grant or revoke the `admin` role;
- retrieve a small operational summary (user/project counts and running/stopped totals);
- fetch and acknowledge sanitized failed-login alert batches.

Inputs use stable user IDs or validated usernames, strict duration bounds, and explicit role values. The API does not return password hashes, email addresses, session tokens, database credentials, raw IP addresses, or project file contents. Every mutation creates an audit entry that identifies the bot actor and target user. Ban/role operations are idempotent and report a clear result.

### Ban state and access enforcement

Keep the existing `disabled` state for administrative account disablement and introduce explicit ban state (`banned`, optional `banned_until`, and optional bounded `ban_reason`) so a temporary ban can expire without clearing an unrelated admin disablement. Authentication, existing session validation, WebSocket checks, and relevant project/SFTP control paths must treat a user as unavailable when disabled or actively banned. An expired timed ban no longer blocks login but does not alter the stopped state of any project.

Applying a ban runs as one serialized backend operation: persist the ban, delete all user sessions, close authenticated terminal/WebSocket sessions through their existing periodic authorization check, then stop every project and its SFTP sidecar. A partial container-stop failure must be reported and audited; the account remains blocked, and retrying the same command retries remaining stops. The bot cannot directly execute Docker operations. Lifting a ban or natural expiry never starts project or SFTP containers. Existing self-protection and last-admin safeguards apply to role changes; the owner bot cannot demote the last Host admin.

Timed bans use a constrained duration parser (e.g. minutes, hours, days; maximum 365 days), store UTC expiry, and are enforced by checking expiry at authorization time. A background task may mark expired rows for display/audit, but correctness must not depend on that task running.

### Failed-login notifications

Host login failures emit sanitized security events from the existing login path into a durable PostgreSQL event queue. On each failed Skarbnik login, the PHP application inserts a row into a dedicated security-event table in Skarbnik's existing MariaDB schema. That row contains only a generated event ID and UTC timestamp; it contains no login value, raw/hashed IP, or password. A backend worker reads those rows through the backend's existing MariaDB connection, copies them idempotently into the PostgreSQL event queue, then removes the imported source rows. The Telegram bot reads and acknowledges the PostgreSQL queue only through the private backend API. The bot token is never present in the PHP application, and the bot gets no database credentials.

The backend aggregates events into notifications containing only source (`host` or `skarbnik`), time window, and attempt count. The queue does not retain passwords, raw or hashed IP addresses, login identifiers, session data, or request bodies. Alerts are rate-limited/aggregated to prevent login floods from spamming Telegram; delivery is at-least-once with event IDs and acknowledgements so retries do not create unbounded duplicates. Failures to deliver are logged locally without secrets and retried with bounded backoff.

## Bot interaction

The initial command set is intentionally small:

- `/start`, `/help`, `/status`
- `/users [query]`, `/user <username>`
- `/ban <username> <duration|permanent> [reason]`, `/unban <username>`
- `/role <username> admin|user`

Commands that change access show a concise confirmation preview with target, duration/role, and consequence before applying. They require a callback from the same allowlisted private chat, then call the backend once and show success or a recoverable error. No command exposes interactive arbitrary SQL, arbitrary shell, Docker commands, database passwords, or finance operations. Login alerts arrive proactively; messages have no sensitive IP or credential content.

## Configuration and deployment

Add documented `.env.example` keys for `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, and `TELEGRAM_INTERNAL_API_SECRET`, with empty/default-disabled behavior that prevents accidental startup as an active admin bot. Validate required settings at startup and fail closed. Do not print values in startup logs, status endpoints, Compose output examples, or documentation. Add the new service with a small memory/CPU/PID cap and JSON log rotation, then verify it restarts under the existing Compose policy. The owner supplies the token and numeric ID directly on the server; they must not be posted in chat or committed.

## Failure handling and audit

- If Telegram is unavailable, the bot retries with bounded backoff; Host continues to operate normally, and durable login events remain queued.
- If the backend API is unavailable, the bot reports a generic temporary error and retries only safe reads; it does not guess whether a mutation succeeded. Mutations carry idempotency keys.
- If stopping a project or SFTP container fails during a ban, login remains blocked, the failure is audited, and the result instructs the owner to retry/check status.
- Rejected Telegram IDs create no account data and receive no operational details. The bot service logs only the rejection category, not the bot token or message body.
- Audit entries distinguish bot-driven actions from panel actions and record actor, target, action, duration/role, outcome, and timestamp without recording credentials.

## Verification and acceptance criteria

1. Backend typecheck and existing tests pass; new tests cover active/expired/permanent bans, disabled-plus-ban interaction, session revocation, last-admin/self safeguards, and idempotent mutations.
2. Integration tests prove ban blocks login and authenticated APIs, deletes sessions, stops only that user's project and SFTP containers, and that unban/expiry never restarts them. Other users' projects remain running.
3. Bot tests prove only the configured numeric ID in a private chat can read or mutate; forged callbacks, group chats, other IDs, malformed durations, usernames, and roles are rejected.
4. Event tests prove Host and Skarbnik failures become sanitized alerts, sensitive values are absent, batching/backoff works, and event retries are bounded/idempotent.
5. Compose validation and startup tests confirm no published port, no Docker socket, no DB/project mounts, resource caps, and that backend operations still run through the existing backend boundary.
6. A deployment smoke test with credentials configured locally exercises `/status`, a test account temporary ban/unban, and a failed-login alert from each application. No credential is included in captured test output.

## Explicit prerequisites and exclusions

Before activation, the owner must configure their Telegram numeric user ID and create a bot token with BotFather, then enter both locally in the server's ignored `.env`. Skarbnik's source/config write location and deployment mechanism must be identified during implementation so its failed-login hook can be installed and checked without exposing the bot token. DNS, Cloudflare Tunnel, public ports, and the existing project routes do not need to change.
