-- Do not discard desired state. Only remove an already empty experimental table.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public.rust_project_intents') IS NOT NULL THEN
  IF EXISTS (SELECT 1 FROM rust_project_intents) THEN
   RAISE EXCEPTION 'runtime intents are not empty; preserve and reconcile before rollback';
  END IF;
 END IF;
END $$;
DROP TABLE IF EXISTS rust_project_intents;
COMMIT;
