-- Apply only to an isolated staging copy with all legacy writers stopped.
-- This additive migration does not rewrite existing project/user records.
BEGIN;
CREATE TABLE IF NOT EXISTS rust_project_intents (
    project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    epoch uuid NOT NULL,
    revision bigint NOT NULL CHECK (revision >= 0),
    desired text NOT NULL CHECK (desired IN ('enabled', 'manual_stopped')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
