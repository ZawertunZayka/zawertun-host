# Telegram Host Administration Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a private Telegram bot for Host user/admin management, permanent and timed bans that stop only the target user's projects and SFTP, and sanitized failed-login alerts from Host and Skarbnik.

**Architecture:** A dependency-light Node.js long-polling bot runs as its own Compose service with no published port or Docker socket. It alone talks to Telegram and calls a narrow backend internal API over a dedicated shared network; the backend validates actions and retains all database and Docker access. Host failures enter a durable PostgreSQL queue, and a backend worker imports sanitized Skarbnik failure rows from its MariaDB schema before the bot delivers acknowledged alert batches.

**Tech Stack:** Existing Fastify/TypeScript backend, Drizzle/PostgreSQL, MariaDB, Node.js built-in `fetch`, Telegram Bot API long polling, Docker Compose, Node test runner.

**Spec:** `docs/superpowers/specs/2026-09-24-telegram-host-admin-bot-design.md`

## Global Constraints

- Only the exact configured Telegram numeric user ID in a private chat may issue commands.
- Bot service has no public port, Docker socket, project mounts, database credentials, or host shell.
- Backend remains the only component that accesses PostgreSQL/MariaDB and Docker.
- Permanent and timed bans immediately revoke sessions and stop the target user's project and SFTP containers.
- Unban and natural ban expiry never restart projects or SFTP automatically.
- Skarbnik notifications contain only source, time window, and aggregate attempt count; never include password, raw/hashed IP, login identifier, session data, or request body.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, and `TELEGRAM_INTERNAL_API_SECRET` stay in the ignored server `.env`; no real credential enters Git or logs.
- Do not change DNS, Cloudflare Tunnel, public ports, or existing project routes.
- Avoid new bot libraries; use Node built-in `fetch` and the built-in test runner.

## Review Focus

- Disabled account plus expired ban: login remains blocked because admin disablement is independent. Test belongs to Task 1.
- Stop failure after ban persistence: the user stays blocked and retry stops remaining containers; test belongs to Task 2.
- Role mutation targeting self or the last admin: reject without changing roles. Test belongs to Task 3.
- Telegram forged callback, group chat, or non-owner ID: no backend request occurs. Test belongs to Task 4.
- Duplicate/out-of-order Skarbnik queue import: one alert event per source row and no identifying data reaches PostgreSQL/Telegram. Test belongs to Task 5.

---

### Task 1: Model ban state and enforce it in every Host auth path

**Files:**
- Modify: `apps/backend/src/schema.ts`
- Modify: `apps/backend/src/db.ts`
- Modify: `apps/backend/src/auth.ts`
- Modify: `apps/backend/src/routes.ts` (WebSocket authorization check)
- Create: `apps/backend/src/accountAccess.ts`
- Test: `tests/security.test.ts`
- Test: `apps/backend/test/accountAccess.test.ts`

**Interfaces:**
- Produces `isUserBlocked({ disabled: boolean; banned: boolean; bannedUntil: Date | null }, now?: Date): boolean` in `accountAccess.ts`.
- Produces SQL columns `users.banned boolean NOT NULL DEFAULT false`, `users.banned_until timestamptz NULL`, `users.ban_reason text NULL`.
- Existing admin disablement continues to use `users.disabled`.

- [ ] **Step 1: Add failing unit tests for access-state combinations**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {isUserBlocked} from '../src/accountAccess.js';

test('disabled blocks even after a timed ban expires',()=>{
  assert.equal(isUserBlocked({disabled:true,banned:true,bannedUntil:new Date('2026-09-23T00:00:00Z')},new Date('2026-09-24T00:00:00Z')),true);
});
test('an expired timed ban does not block by itself',()=>{
  assert.equal(isUserBlocked({disabled:false,banned:true,bannedUntil:new Date('2026-09-23T00:00:00Z')},new Date('2026-09-24T00:00:00Z')),false);
});
test('a permanent ban blocks without an expiry',()=>{
  assert.equal(isUserBlocked({disabled:false,banned:true,bannedUntil:null}),true);
});
```

- [ ] **Step 2: Run the access-state tests and confirm the helper is missing**

Run: `cd /root/zawertun-host/apps/backend && node --import tsx --test test/accountAccess.test.ts`

Expected: FAIL because `accountAccess.ts` does not exist yet.

- [ ] **Step 3: Add schema migration and access helper**

Add the three ban columns both to the Drizzle `users` declaration and to `migrate()` using `ALTER TABLE users ADD COLUMN IF NOT EXISTS ...`. Implement `isUserBlocked` so disabled always blocks; otherwise a permanent ban blocks, and a timed ban blocks only while `banned_until > now`.

- [ ] **Step 4: Apply the helper consistently to password login, sessions, APIs and terminal sockets**

Update `auth.ts` session query to exclude active blocks, and login to return the existing generic invalid-credentials response for blocked accounts. Update the WebSocket session recheck in `routes.ts` to require `disabled=false AND NOT(active ban)`. Keep account checks server-side; do not rely on panel visibility.

- [ ] **Step 5: Run focused and existing backend tests**

Run: `cd /root/zawertun-host/apps/backend && node --import tsx --test test/accountAccess.test.ts ../../tests/security.test.ts`

Expected: PASS, including the existing Origin and auth security tests.

---

### Task 2: Add durable sanitized login events and reliable ban side effects

**Files:**
- Modify: `apps/backend/src/schema.ts`
- Modify: `apps/backend/src/db.ts`
- Modify: `apps/backend/src/auth.ts`
- Modify: `apps/backend/src/runtime.ts` only if a focused helper is required; otherwise call existing `cname`, `docker`, and `stopSftp` from the new service module.
- Create: `apps/backend/src/securityEvents.ts`
- Create: `apps/backend/src/accountAdmin.ts`
- Test: `apps/backend/test/securityEvents.test.ts`
- Test: `apps/backend/test/accountAdmin.test.ts`

**Interfaces:**
- `buildLoginEvent(source: 'host'|'skarbnik', at?: Date): {id:string; source:'host'|'skarbnik'; createdAt:Date}` and `recordFailedLogin(source: 'host'|'skarbnik', at?: Date): Promise<void>`; neither accepts nor persists a login field or address.
- `applyBan(userId: string, until: Date|null, reason?: string): Promise<{stoppedProjects: number; failures: string[]}>` persists the ban and deletes sessions before attempting to stop every target project and SFTP sidecar under `exclusive()`.
- `liftBan(userId: string): Promise<void>` clears ban fields only and never starts containers.
- `security_events`: `id text PRIMARY KEY`, `source text CHECK source IN ('host','skarbnik')`, `created_at timestamptz NOT NULL`, `delivered_at timestamptz NULL`; Host IDs are `host:<random UUID>`, imported Skarbnik IDs are `skarbnik:<source row ID>`.

- [ ] **Step 1: Add failing event-sanitization tests**

```ts
test('failed login event contains only source, opaque ID and timestamp',()=>{
  const event=buildLoginEvent('host',new Date('2026-09-24T12:00:00Z'));
  assert.equal(event.id.startsWith('host:'),true);
  assert.deepEqual({source:event.source,createdAt:event.createdAt},{source:'host',createdAt:new Date('2026-09-24T12:00:00Z')});
});
test('failed login event rejects other sources',()=>{
  assert.throws(()=>buildLoginEvent('admin' as any),/source/i);
});
```

- [ ] **Step 2: Add failing ban lifecycle tests with injected container operations**

Cover session deletion before stop attempts, all target project/SFTP containers attempted, unrelated project IDs never passed to stop, failure leaves the ban persisted, and retry does not restart anything.

- [ ] **Step 3: Implement event persistence and host login hooks**

Create the durable event table/index in `migrate()`. On each failed Host login, call `recordFailedLogin('host')` after generic credential validation fails; ensure the call does not log or retain request body, identifier, IP, or password. Rate limiting remains in place.

- [ ] **Step 4: Implement ban/lift operations behind dependency-injected container actions**

`applyBan` writes active ban state and removes sessions first, then enumerates projects by `user_id`; for each project it attempts to stop `cname(project.id)` and `zh-sftp-${project.id}`. Collect failures per project instead of swallowing them. `liftBan` clears `banned`, `banned_until`, and `ban_reason`, with no Docker call.

- [ ] **Step 5: Run focused tests**

Run: `cd /root/zawertun-host/apps/backend && node --import tsx --test test/securityEvents.test.ts test/accountAdmin.test.ts`

Expected: PASS; failure-injection tests show blocked accounts remain blocked when a Docker stop fails.

---

### Task 3: Expose a narrow authenticated internal bot API

**Files:**
- Modify: `apps/backend/src/config.ts`
- Modify: `apps/backend/src/auth.ts`
- Modify: `apps/backend/src/routes.ts`
- Create: `apps/backend/src/botApi.ts`
- Modify: `apps/backend/src/db.ts` (audit action representation only if needed)
- Test: `apps/backend/test/botApi.test.ts`

**Interfaces:**
- `POST /internal/bot/v1/users/search` body `{query?: string}` returns only `id`, `username`, `role`, `disabled`, active ban status/expiry, project count, and project runtime/status/slug.
- `POST /internal/bot/v1/users/:id/ban` body `{until: ISODate|null, reason?: string, idempotencyKey: string}`.
- `POST /internal/bot/v1/users/:id/unban` body `{idempotencyKey: string}`.
- `POST /internal/bot/v1/users/:id/role` body `{role:'admin'|'user', idempotencyKey:string}`.
- `GET /internal/bot/v1/status` returns user count, project count, and running/stopped counts only.
- `GET /internal/bot/v1/security-events?limit=20` returns aggregated source/window/count plus opaque event IDs; `POST /internal/bot/v1/security-events/ack` accepts event IDs.
- Internal calls use `Authorization: Bearer <TELEGRAM_INTERNAL_API_SECRET>` with constant-time comparison. Only the bot network can reach port 3000; Caddy does not proxy `/internal/`.

- [ ] **Step 1: Add failing route tests for invalid/missing bearer, valid read and field minimization**

Assert no response includes email, `password_hash`, DB credentials, IP, or event request contents.

- [ ] **Step 2: Add failing role and ban mutation tests**

Reject self-demotion and demotion of the final Host admin; permit other role updates. Reject invalid UUIDs, invalid role values, expiry in the past, and durations over 365 days. Verify repeated idempotency keys do not repeat side effects.

- [ ] **Step 3: Implement environment validation and bot route guard**

Parse `TELEGRAM_INTERNAL_API_SECRET` as an optional setting in backend config so the existing platform continues to start before bot setup; if empty, every internal bot route fails closed with 503. When configured, require at least 64 hex characters. In the global Origin hook, allow missing Origin only for `/internal/bot/v1/*`; each route must execute `botApi` bearer authentication before reading/mutating data. Keep normal `/api/*` origin and session rules unchanged.

- [ ] **Step 4: Implement endpoint handlers and audit writes**

Use `accountAdmin.ts` for ban/unban, validate UUIDs and payloads with Zod, mask secrets in logs, and audit bot actions with action prefix `telegram.` plus target ID and outcome. Enforce last-admin protection inside backend, not in bot UI.

- [ ] **Step 5: Implement durable event batch/ack semantics**

Aggregate pending events into time windows by `source`; return opaque event IDs and counts. Acknowledge only known pending IDs. Keep delivery retryable until ack and make ack idempotent.

- [ ] **Step 6: Run API tests and typecheck**

Run: `cd /root/zawertun-host/apps/backend && node --import tsx --test test/botApi.test.ts && npm run check`

Expected: PASS with no TypeScript errors.

---

### Task 4: Build the single-owner Telegram long-polling service

**Files:**
- Create: `apps/telegram-bot/Dockerfile`
- Create: `apps/telegram-bot/src/bot.mjs`
- Create: `apps/telegram-bot/src/commands.mjs`
- Create: `apps/telegram-bot/test/bot.test.mjs`
- Modify: `docker-compose.yml`
- Modify: `.env.example`
- Modify: `.gitignore` only if `.env` is not already ignored (verify before editing).

**Interfaces:**
- `authorizeUpdate(update, ownerId): boolean` accepts only private-chat messages/callbacks where both `from.id` and private `chat.id` match the configured numeric ID.
- `parseCommand(text): {name:string,args:string[]}|null` rejects malformed/unknown input without executing it.
- Bot invokes the API paths from Task 3 only; Bot API polling uses Telegram `getUpdates` and send/edit message endpoints via built-in `fetch`.
- Compose service `telegram-bot` receives `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `TELEGRAM_INTERNAL_API_SECRET`, and backend URL; no ports, volumes, Docker socket, or DB variables.

- [ ] **Step 1: Add failing tests for owner-only private-chat authorization and strict command parsing**

Test allowed private message, wrong Telegram ID, group, channel, callback forged by other user, unknown command, and malformed ban/role arguments. Assert rejected updates cause zero backend fetches.

- [ ] **Step 2: Add failing tests for confirmation callback binding**

Create a ban preview, then prove callback succeeds only from the same owner ID and chat and only for the pending command payload; expired or replayed callbacks do nothing.

- [ ] **Step 3: Implement command parsing and Telegram HTTP wrapper**

Use `fetch` with abort timeouts and bounded retry for `getUpdates`; redact tokenized Telegram URLs and response body from logs. Store update offset in process memory; apply idempotency keys to mutations. Commands: `/start`, `/help`, `/status`, `/users [query]`, `/user <username>`, `/ban <username> <duration|permanent> [reason]`, `/unban <username>`, `/role <username> admin|user`.

- [ ] **Step 4: Implement confirmation flow and generic failure responses**

For ban and role changes, show target and effect in a confirmation message. Put only an opaque random one-use callback ID in Telegram callback data; hold its operation in memory for at most 2 minutes. Never put secrets or login event data in callback data.

- [ ] **Step 5: Add Compose service with isolation/resource caps**

Use `node:22-alpine`, `read_only: true`, dropped capabilities, `no-new-privileges`, a 96 MiB memory limit, 0.25 CPU, 48 PIDs, tmpfs `/tmp`, and existing JSON log rotation. Create a dedicated `bot-net` and attach only `telegram-bot` plus backend. Do not add `ports`, mounts, Docker socket, or DB environment values. Set profile `telegram` so the service stays disabled until credentials are locally configured; document startup with `docker compose --profile telegram up -d telegram-bot`.

- [ ] **Step 6: Run bot unit tests and Compose config validation**

Run: `cd /root/zawertun-host/apps/telegram-bot && node --test test/bot.test.mjs`

Run: `cd /root/zawertun-host && docker compose config -q`

Expected: both exit 0; the rendered bot service contains no port binding or host mount.

---

### Task 5: Integrate Skarbnik failures without exposing identifiers

**Files:**
- Modify: Skarbnik PHP app's existing login failure handler and schema migration at deployed path `/opt/zawertun-host/data/projects/8c756e50-1cf7-46eb-a1db-e5076d04d4ac/net2ftp-1790268846/` after confirming the current file names and backup method.
- Modify: `apps/backend/src/securityEvents.ts` (MariaDB queue import worker).
- Modify: `apps/backend/src/server.ts` (start/stop worker lifecycle).
- Test: `apps/backend/test/skarbnikEventImport.test.ts`.

**Interfaces:**
- Skarbnik migration adds `zh_security_events(id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, created_at DATETIME(6) NOT NULL)` to its existing schema.
- Failed login inserts exactly one event row with UTC timestamp and no username, password, address, or IP hash.
- Backend importer reads rows in ascending `id`, inserts PostgreSQL event IDs deterministically as `skarbnik:<id>`, and deletes source rows only after successful idempotent insert.

- [ ] **Step 1: Inspect deployed Skarbnik login handler and capture a protected backup**

Read the exact login route and schema migration mechanism. Before any edit, copy each target file into a timestamped backup under `/opt/zawertun-host/backups/` with mode `0600`; do not print config contents or secrets. If the app is not writable through the current authorized workspace, request the necessary filesystem escalation before writing.

- [ ] **Step 2: Add importer tests with duplicate, ordered, and failed-insert rows**

Prove rows are ordered, deterministic event IDs prevent duplicates, source rows remain if PostgreSQL insert fails, and imported event objects contain only source and timestamp.

- [ ] **Step 3: Implement PostgreSQL importer and bounded polling**

Use existing backend MariaDB pool; use prepared statements and process a small fixed batch every 10 seconds. Import rows before deleting them. Ensure failed cycles do not stop the backend and log only error category/count.

- [ ] **Step 4: Add Skarbnik table and insert hook**

Keep the existing failed-login throttle behavior intact. Insert one event row after a rejected login, with no request values. Run the migration, test one controlled failure, and verify the new row contains only ID/timestamp before enabling notifications.

- [ ] **Step 5: Verify cleanup, alert aggregation, and no secrets in logs**

Submit controlled Host and Skarbnik failed logins, inspect the Telegram alert content, then verify source rows were imported/removed and no password, identifier, or address appears in logs or messages.

---

### Task 6: End-to-end verification, deployment instructions, and operational handoff

**Files:**
- Modify: `apps/backend/package.json` (test script includes new TypeScript tests).
- Modify: `README.md`
- Create: `docs/TELEGRAM_BOT.md`
- Modify: `STATUS.md`
- Modify: `docker-compose.yml` only for fixes proven by the end-to-end checks.
- Test: `tests/telegram-admin.integration.mjs`

**Interfaces:**
- `npm test` includes backend auth/admin/event tests and Node bot unit tests.
- `docs/TELEGRAM_BOT.md` documents local token/owner-ID setup, profile-based startup, command list, backup/rollback, and safe log inspection without showing secret values.

- [x] **Step 1: Add integration tests using a fake Telegram API and isolated test users**

Create two non-admin test accounts and at least one project/SFTP pair for each. Simulate authorized `/ban userA 10m`, verify only A is blocked and stopped, then unban/expire and verify nothing restarts. Assert B remains accessible and running. Simulate unauthorized update and assert no Host mutation.

- [x] **Step 2: Run complete automated checks**

Run: `cd /root/zawertun-host/apps/backend && npm test && npm run check`

Run: `cd /root/zawertun-host && docker compose config -q`

Run: `cd /root/zawertun-host && node --test apps/telegram-bot/test/bot.test.mjs tests/telegram-admin.integration.mjs`

Expected: all commands pass; tests use no production account or credential.

- [x] **Step 3: Verify secret and isolation boundaries**

Run `git check-ignore .env`, `git status --short`, and inspect Compose config with values redacted. Confirm bot service has no port, mount, Docker socket, or DB variables; confirm only ignored `.env` carries owner ID/token/service secret. Do not display values.

- [x] **Step 4: Write concise operational docs and rollback steps**

Document BotFather token and numeric owner ID setup, generating the internal secret with `openssl rand -hex 32`, starting/stopping the `telegram` profile, checking health/logs with sensitive-field redaction, and rollback by stopping only `telegram-bot`. Explain that projects stay stopped after unban/expiry. No finance commands are documented.

- [x] **Step 5: Deploy after credentials were installed in protected production `.env`**

Back up `.env`, Compose config, backend files, and Skarbnik target files before production edits. Rebuild/restart only backend and the opt-in bot service; leave Caddy, Tunnel, database containers, and user project routing unchanged. Verify the bot responds to the configured owner's `/status`, unauthorized identities do not receive access, and one controlled failed login from each app produces a sanitized notification.

- [x] **Step 6: Update `STATUS.md` with verified state**

Record WORKING/BROKEN/NOT IMPLEMENTED, service state, resource use, security test results, remaining credential prerequisites, and exact rollback command. Never include Telegram token, internal secret, user passwords, or event identifiers.

---

## Execution Notes

- The current local workspace has no `.git` directory, so the planned Git commit checkpoints cannot be created here. Preserve reviewable task boundaries and backups; do not claim a commit was made.
- The live Skarbnik PHP endpoint was backed up to the protected dated backup folder, patched only to record a UTC event timestamp, and linted in its PHP container. Backend startup created its shared event table; no public routing or database service was changed.
- The owner supplied Telegram credentials in chat; they were transferred directly into `/opt/zawertun-host/.env` without printing them. Rotate the token via BotFather after first private-chat activation because chat is not an appropriate long-term secret store.
- Telegram `getMe`, the isolated authenticated backend status endpoint, and Compose running state all passed. Telegram still requires the owner to send `/start` once before the bot can message them; no production failed-login notification was triggered before that user action.
- Integration ran from the backend package context so Node resolves the package-local `tsx` loader. The supported `node --import tsx --test` command passed.
