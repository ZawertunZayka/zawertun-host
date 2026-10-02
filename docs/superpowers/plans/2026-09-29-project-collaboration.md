# Project Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a project owner share one project with registered Zawertun Host users and assign enforceable per-project permissions.

**Architecture:** Keep `projects.user_id` as the single owner. Store collaborators in an additive `project_members` table and resolve project permissions centrally in the backend for every project API. Add an owner-facing Polish access screen; shared projects remain outside collaborators' quotas.

**Tech Stack:** Existing Fastify/TypeScript, Drizzle ORM, PostgreSQL, React/Vite, Node test runner, current cookie sessions and existing file/terminal/database services.

**Spec:** `docs/superpowers/specs/2026-09-29-project-collaboration-design.md`

## Global Constraints

- Project owner stays in `projects.user_id`; one project has exactly one owner.
- Collaborators are existing registered users invited by username.
- The owner and existing admin override have all project permissions; membership management and project deletion remain owner-only except the existing admin override.
- Shared projects do not consume the collaborator's project slots or account storage quota.
- Every permission is checked server-side; hiding controls is not authorization.
- Project files remain inside the project storage area; terminal remains inside the selected project's container.
- No Docker socket, host filesystem, host shell, runtime, routing, Caddy, Tunnel, SSH, or firewall changes.
- Permission keys are exactly `files`, `project_control`, `terminal`, `logs`, `databases`, and `sftp`, each a boolean.
- Never include secrets or database credentials in membership responses or audit records.
- The working tree has no Git metadata; before editing, save copies of touched source files under `backups/project-collaboration-20260929/` and do not claim a Git commit.

## Review Focus

- Unknown permission names or non-boolean values must be rejected; pin this in Task 1's permission-validation tests.
- A shared project's ID must remain indistinguishable from an inaccessible ID; pin this in Task 3's cross-user API checks.
- A collaborator must not gain owner-only delete/member controls even when all ordinary permissions are true; pin this in Task 3's API checks.
- Revoking membership must deny the next REST request and close an already-open terminal at its next permission heartbeat; pin the REST and websocket revocation behavior in Task 3.
- Shared projects must not count toward collaborator quotas, including when their visible project list contains both owned and shared projects; pin this in Task 3's list/create/quota checks.

---

### Task 1: Permission contract

**Files:**
- Create: `apps/backend/src/projectPermissions.ts`
- Create: `apps/backend/test/projectPermissions.test.ts`

**Interfaces:**
- Produces `ProjectPermission = 'files' | 'project_control' | 'terminal' | 'logs' | 'databases' | 'sftp'`.
- Produces `ProjectPermissions`, a record of those six keys to booleans.
- Produces `normalizeProjectPermissions(input: unknown): ProjectPermissions`, which rejects unknown keys and non-boolean values and fills omitted allowed keys with `false`.
- Produces `hasProjectPermission(input: ProjectPermissions, permission: ProjectPermission): boolean`.
- Produces `effectiveProjectPermissions(input, { owner, admin })`, which returns all `true` for the existing owner/admin overrides and normalized membership permissions otherwise.

- [ ] **Step 1: Write failing tests** for empty permissions, a single enabled permission, partial permission defaults, unknown keys, and non-boolean values.
- [ ] **Step 2: Run the focused test** with `cd apps/backend && node --import tsx --test test/projectPermissions.test.ts`; confirm it fails because the module does not exist.
- [ ] **Step 3: Implement the permission types and normalization** in `apps/backend/src/projectPermissions.ts` with a fixed allowlist and no implicit grants.
- [ ] **Step 4: Run the focused test** and confirm all permission contract assertions pass.

### Task 2: PostgreSQL membership schema

**Files:**
- Modify: `apps/backend/src/schema.ts`
- Modify: `apps/backend/src/db.ts`
- Create: `apps/backend/test/projectMembershipSchema.test.ts`
- Test: `tests/integration.mjs` in Task 3 exercises the startup migration against the isolated local stack.

**Interfaces:**
- Produces Drizzle table `project_members` with `project_id`, `user_id`, `permissions`, `created_at`, and `updated_at`.
- Composite primary key is `(project_id, user_id)`; both foreign keys cascade on delete; `permissions` is JSONB.
- Startup migration is additive and safe to execute repeatedly.

- [ ] **Step 1: Write failing Drizzle metadata tests** for composite project/user primary key, JSONB permission column, and cascading foreign keys.
- [ ] **Step 2: Run `node --import tsx --test test/projectMembershipSchema.test.ts`** and confirm the table export is missing.
- [ ] **Step 3: Add `project_members` to Drizzle schema and `CREATE TABLE IF NOT EXISTS` to `migrate()`**; retain all existing tables and ownership columns.
- [ ] **Step 4: Run the focused schema test and backend typecheck**; confirm clean pass.
- [ ] **Step 5: In Task 3's isolated local-stack test, verify migration creates the table, stores normalized permission JSON, and can be applied on a second backend start.** Do not point migration tests at production.

### Task 3: Central access checks and API

**Files:**
- Create: `apps/backend/src/projectAccessPolicy.ts`
- Create: `apps/backend/src/projectMembersApi.ts`
- Create: `apps/backend/src/terminalAccess.ts`
- Modify: `apps/backend/src/auth.ts`
- Modify: `apps/backend/src/routes.ts`
- Modify: `tests/integration.mjs` only to make its target explicit and staging-configurable; do not run it against the public service.
- Create: `apps/backend/test/projectAccessPolicy.test.ts`
- Create: `apps/backend/test/projectMembersApi.test.ts`
- Create: `apps/backend/test/terminalAccess.test.ts`

**Interfaces:**
- `owned(req, permission?: ProjectPermission)` returns the project only when the caller is owner/admin or has the named membership permission; omitted permission means overview access for a member.
- Add `ownedForManagement(req)` for owner/admin-only membership management and project deletion.
- `resolveProjectAccess()` in `projectAccessPolicy.ts` returns `null` for inaccessible projects and `{ isOwner, permissions }` for owner/admin/member access.
- `projectMembersApi.ts` registers the four Fastify routes using injected project/member store operations; production adapters use PostgreSQL/Drizzle and tests use an in-memory store.
- `GET /api/projects/:id/members` returns safe `{ user_id, username, permissions, created_at }` rows to owner/admin only.
- `POST /api/projects/:id/members` accepts `{ username, permissions }` and adds an existing enabled account.
- `PATCH /api/projects/:id/members/:userId` replaces the validated permission set.
- `DELETE /api/projects/:id/members/:userId` revokes membership.
- Member mutations are audited without credentials; project list rows include `is_owner` and effective permissions.

- [ ] **Step 1: Write failing policy tests** for owner/admin full grants, member grants, missing membership, denied capabilities, malformed stored permissions, and indistinguishable 404 access decisions.
- [ ] **Step 2: Run `node --import tsx --test test/projectAccessPolicy.test.ts`** and confirm `resolveProjectAccess` is missing.
- [ ] **Step 3: Implement `resolveProjectAccess()`** using the Task 1 permission contract and run its focused tests.
- [ ] **Step 4: Write failing Fastify inject tests** for membership GET/POST/PATCH/DELETE, manager-only access, username/account/owner/duplicate validation, and safe response fields using a small in-memory store.
- [ ] **Step 5: Run the focused API test** and confirm the routes are not registered.
- [ ] **Step 6: Implement the injected membership route plugin and wire PostgreSQL operations** with transactional audit writes; run route tests.
- [ ] **Step 7: Use `owned(req, permission?)` for each existing project endpoint**: files=`files`, lifecycle/packages=`project_control`, terminal=`terminal`, logs=`logs`, database=`databases`, SFTP=`sftp`; overview requires accessible membership. Use owner/admin checks for member management and delete.
- [ ] **Step 8: Return owned plus shared projects with `is_owner` and effective permissions** while calculating quotas only from `projects.user_id`; verify access metadata and quota behavior with the policy/API tests.
- [ ] **Step 9: Write a failing terminal-access test** asserting a rejected permission recheck closes the socket with code 1008 and a successful recheck leaves it open; run it and confirm the helper is missing.
- [ ] **Step 10: Add `enforceTerminalProjectAccess()`** and call it from the existing websocket heartbeat after the session validity query; run the focused test.
- [ ] **Step 11: Run focused backend tests and `npm run check`; test the additive migration on a separate, disposable PostgreSQL instance if available.**
- [ ] **Step 10: Run focused backend tests and `npm run check`; test the additive migration on a separate, disposable PostgreSQL instance if available.**

### Task 4: Owner access screen and collaborator affordances

**Files:**
- Create: `apps/frontend/src/projectAccessUi.ts`
- Modify: `tests/frontend.test.ts`
- Create: `apps/frontend/src/ProjectMembers.tsx`
- Modify: `apps/frontend/src/main.tsx`
- Modify: `apps/frontend/src/style.css`
- Test: `tests/frontend.test.ts` plus the existing frontend typecheck/build.

**Interfaces:**
- `canShowProjectAction(access, permission)` returns true for an owner or for a collaborator with that exact permission.
- `canManageProjectMembers(access)` is true only for the owner.
- `ProjectMembers` receives project ID and existing `api`, `run`, and permission metadata, and calls the four `/projects/:id/members` routes from Task 3.
- Owner sees a `Dostęp` project tab; collaborators do not see the member-management controls.
- Project list/header shows `Właściciel` or `Współdzielony`; action controls render only for available permissions.

- [ ] **Step 1: Add failing tests** for owner/editor action visibility, owner-only member management, and denied unspecified permissions using the frontend's existing Node test conventions.
- [ ] **Step 2: Run frontend focused tests** and confirm the new behavior is absent.
- [ ] **Step 3: Implement `ProjectMembers.tsx`** with username add, six labeled permission checkboxes, current-member list, permission save, confirmed revoke, loading/empty/error/success states, and accessible labels.
- [ ] **Step 4: Wire owner-only `Dostęp` tab and collaborator indicators/actions** into the existing project views without changing API semantics outside the new metadata.
- [ ] **Step 5: Run frontend tests, `npm run typecheck`, and `npm run build`**; check compact desktop and narrow mobile layouts for the new section.

### Task 5: End-to-end regression and deployment readiness

**Files:**
- Modify: `tests/integration.mjs` only for fixes exposed by final testing.
- Modify: `STATUS.md` or the current status document only after a deployment is explicitly prepared and verified.

**Interfaces:**
- No new API or data model beyond Tasks 1–4.

- [ ] **Step 1: Run the full existing backend suite** with `cd apps/backend && npm test`.
- [ ] **Step 2: Run only tests isolated from production**; if full endpoint-to-DB integration cannot be provisioned locally, state that limit instead of targeting the public stack.
- [ ] **Step 3: Re-run backend typecheck and frontend typecheck/build** after any fixes.
- [ ] **Step 4: Prepare a deployment backup and a deployment checklist**; do not change Cloudflare, Caddy, database schema in production, or running services until the locally verified build is ready for a separately safe deployment.

## Execution note

The plan is intentionally native-first because the project has no Git worktree, most tasks share the central authorization contract, and coordinated edits are safer with one implementer maintaining that contract end-to-end. A fresh independent review should inspect authorization route coverage and websocket revocation after implementation.
