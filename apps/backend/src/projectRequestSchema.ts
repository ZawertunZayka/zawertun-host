/** Additive schema only. Existing projects/accounts and quotas are untouched. */
export const projectRequestMigration=`
CREATE TABLE IF NOT EXISTS project_requests(
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 project_name text NOT NULL CHECK(length(project_name) BETWEEN 1 AND 60),
 type text NOT NULL CHECK(type IN ('static','php')),
 justification text NOT NULL CHECK(length(justification) BETWEEN 20 AND 2000),
 purpose text NOT NULL CHECK(length(purpose) BETWEEN 10 AND 1000),
 user_comment text NOT NULL DEFAULT '' CHECK(length(user_comment)<=1000),
 admin_comment text NOT NULL DEFAULT '' CHECK(length(admin_comment)<=1000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','waiting','approved','rejected','cancelled','expired','fulfilled')),
 reserved_storage_mb integer NOT NULL DEFAULT 0 CHECK(reserved_storage_mb BETWEEN 0 AND 4096),
 expires_at timestamptz,
 project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
 fulfilled_project_id uuid,
 reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 CHECK(status<>'approved' OR (expires_at IS NOT NULL AND reserved_storage_mb>=64))
);
CREATE UNIQUE INDEX IF NOT EXISTS project_requests_active_owner_type ON project_requests(user_id,type) WHERE status IN ('pending','waiting','approved');
CREATE INDEX IF NOT EXISTS project_requests_user_created ON project_requests(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS project_requests_status_created ON project_requests(status,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS project_requests_approved_expiry ON project_requests(expires_at) WHERE status='approved';
CREATE TABLE IF NOT EXISTS project_request_events(
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES project_requests(id) ON DELETE CASCADE,
 user_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','waiting','approved','rejected','cancelled','expired','fulfilled')),
 actor text NOT NULL CHECK(actor IN ('user','admin','system')),
 comment text NOT NULL DEFAULT '' CHECK(length(comment)<=1000),
 read_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp())
);
CREATE INDEX IF NOT EXISTS project_request_events_history ON project_request_events(request_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS project_request_events_unread ON project_request_events(user_id,created_at DESC) WHERE read_at IS NULL;
`;
