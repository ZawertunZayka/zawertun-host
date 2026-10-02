# Project collaboration design

## Goal

Allow a project owner to share one hosting project with other registered Zawertun Host users and choose each collaborator's permissions. Preserve the current project owner, quotas, project runtime isolation, and backend authorization boundary.

## Scope and constraints

- Owners invite existing accounts by username; this version does not create email invitations or accounts.
- A project keeps exactly one owner in `projects.user_id`.
- The owner grants and revokes collaborator permissions. Project deletion and membership management remain owner-only (admins retain the platform's existing administrative override).
- Collaborators see shared projects in their project list but do not own them, consume the owner's project slots, or gain access to the owner's other projects.
- All permissions are enforced by the backend. UI visibility is only a convenience.
- No Docker socket, host filesystem, or host-shell access is added. Existing project terminal remains scoped to the project's own container.
- No project runtime or routing changes are required.

## Permission model

Persist a validated permission object per `(project_id, user_id)` membership:

- `files`: list, read, upload, create, edit, rename, extract, and delete files in this project.
- `project_control`: start, stop, restart, and change allowed runtime packages for this project.
- `terminal`: open the existing project-container terminal.
- `logs`: read this project's logs.
- `databases`: read this project's database credentials and use existing project database creation actions.
- `sftp`: configure/use this project's existing SFTP integration.

Reading project identity and status is required to display an accessible project and its overview. The owner and existing admin override have all permissions. No permission can grant access outside the selected project.

## Data and authorization

- Add an additive PostgreSQL `project_members` table with a composite primary key `(project_id, user_id)`, foreign keys with cascade deletion, a JSONB permissions column, and `created_at` / `updated_at` timestamps.
- Validate persisted and incoming permission objects against one server-side allowlist. Unknown keys and non-boolean values are rejected.
- Replace owner-only access resolution for normal project routes with a centralized project access check that returns both the project and the effective permissions. Keep an explicit owner-only check for membership changes and project deletion.
- Make `/api/projects` return projects owned by the caller plus projects shared with them, with `is_owner` and effective access metadata. Project creation and quota accounting continue to query `projects.user_id` only.
- Provide owner-only member list, add-by-username, update-permissions, and remove endpoints under `/api/projects/:id/members`. Reject self-invitation, owner duplication, disabled accounts, missing users, and duplicate memberships with safe responses.
- Audit invite, permission update, and removal actions without recording credentials.
- Re-check `terminal` permission during the existing websocket session heartbeat so revocation closes an already-open terminal promptly.
- Keep admin project visibility and existing admin user controls intact.

## Frontend

- Add a project `Dostęp` section visible to owners, with username-based add, an editable checkbox for each permission, a list of current collaborators, and a confirmed revoke action.
- Project list and overview show a clear `Właściciel` / `Współdzielony` indicator.
- Collaborators see only actions granted to them. Owner-only controls (sharing and deleting) are hidden for usability, but backend authorization remains authoritative.
- Preserve existing Zawertun Host design tokens, Polish copy, responsive behavior, and accessible labels/focus states.

## Failure handling

- Missing or inaccessible project IDs continue to return the same not-found response, avoiding project enumeration.
- A user who loses access cannot continue making REST calls. Open terminal sessions close on the next access heartbeat.
- A removed collaborator's project disappears on the next projects refresh.
- Membership changes and permission changes are transactional and audited.

## Verification

- Unit tests cover permission normalization, owner/admin overrides, unknown permission rejection, and each allow/deny capability.
- API/integration tests use two users and prove that a collaborator can only perform granted operations, cannot delete/share the project, cannot access another project, and loses access immediately after revocation.
- Test project list and quota behavior: shared projects are visible but do not count against the collaborator's project quota.
- Test terminal access and revocation without ever entering the host shell.
- Run backend tests/typecheck and frontend tests/typecheck/build. Verify responsive owner/collaborator project screens.

## Out of scope

- Email invitations, external-domain invitations, granular per-file permissions, real-time co-editing/collaborative cursors, billing changes, runtime changes, and altering Cloudflare/Caddy/Tunnel infrastructure.

## Review note

This repository checkout has no Git metadata (`git status` reports it is not a repository), so the design is saved as a reviewable Markdown file but cannot be committed here.
