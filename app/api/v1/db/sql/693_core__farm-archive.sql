-- =============================================================================
-- 693_core__farm-archive.sql: deleting a farm archives it (owner decision, 2026-12-29).
-- -----------------------------------------------------------------------------
-- DELETE /farm/farms/:id no longer removes the farm. It is marked archived:
--   status 'archived', archived_at, archived_by, and the status it had (to restore).
--   A trigger keeps status and archived_at in step for every writer.
-- An archived farm is hidden from customers everywhere, and so is everything held about
-- it by farm_id (zones, readings, alerts, schedules, twins and so on), by one RESTRICTIVE
-- row policy per table, 'farm_archive'. Restrictive policies can only take rows away, so
-- tenant isolation and the supplier scope (380) are unchanged.
-- Kept visible: the reports already made (farm.report, and their share links through it),
-- and credits (billing.*), which name the farm but are the account's.
-- Workers read through the platform connection, which these policies do not bind: they
-- already only take farms with status 'active'.
-- The data export, restore and the archived list see archived farms by setting
-- rwr.show_archived = 'on' in their own transaction. Closing and erasing an account go
-- through the platform connection and remove archived farms with the rest.
-- Tables added by later migrations get the policy too: the migration runner calls
-- farm.apply_archive_scope() after every run. Docs: docs/features/farm-settings.md.
-- Additive and safe to re-run.
-- =============================================================================

ALTER TABLE farm.farm_profile
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS archived_by UUID NULL,
  ADD COLUMN IF NOT EXISTS status_before_archive TEXT NULL;

-- status 'archived' and archived_at always agree, whoever writes the row: a farm given the
-- status by any other door (an older script, a test) is archived from then; one given any
-- other status is no longer archived. The archive and restore routes set both themselves.
UPDATE farm.farm_profile SET archived_at = updated_at, status_before_archive = 'active'
 WHERE status = 'archived' AND archived_at IS NULL;
CREATE OR REPLACE FUNCTION farm.farm_archive_in_step() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'archived' AND NEW.archived_at IS NULL THEN
    NEW.archived_at := now();
    NEW.status_before_archive := COALESCE(NEW.status_before_archive, 'active');
  ELSIF NEW.status <> 'archived' AND NEW.archived_at IS NOT NULL THEN
    NEW.archived_at := NULL; NEW.archived_by := NULL; NEW.status_before_archive := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS farm_archive_in_step ON farm.farm_profile;
CREATE TRIGGER farm_archive_in_step BEFORE INSERT OR UPDATE OF status, archived_at ON farm.farm_profile
  FOR EACH ROW EXECUTE FUNCTION farm.farm_archive_in_step();
CREATE INDEX IF NOT EXISTS farm_profile_archived_idx ON farm.farm_profile (tenant_id) WHERE archived_at IS NOT NULL;

-- The current customer's archived farms, worked out once per statement. Empty when the
-- transaction asked to see them (rwr.show_archived = 'on') or names no customer.
-- SECURITY DEFINER: it reads farm_profile past the policy it serves, for this tenant only.
CREATE OR REPLACE FUNCTION farm.archived_farm_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, farm AS $$
  SELECT CASE WHEN current_setting('rwr.show_archived', true) = 'on' THEN '{}'::uuid[]
              ELSE COALESCE((SELECT array_agg(f.id) FROM farm.farm_profile f
                              WHERE f.archived_at IS NOT NULL
                                AND f.tenant_id = NULLIF(current_setting('rwr.tenant_id', true), '')::uuid), '{}'::uuid[]) END
$$;
REVOKE ALL ON FUNCTION farm.archived_farm_ids() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app') THEN
    GRANT EXECUTE ON FUNCTION farm.archived_farm_ids() TO farm_app;
  END IF;
END $$;

-- One policy per farm table that holds a farm's data by farm_id, and on the farm itself.
-- A table with no row security is left alone (tenant isolation must come first; the
-- supplier tests fail on it). farm.report keeps its rows: reports are kept and stay readable.
CREATE OR REPLACE FUNCTION farm.apply_archive_scope() RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE
  -- The cast makes it one value worked out once per statement (an InitPlan), not a subquery
  -- whose rows ALL would compare one by one.
  hidden CONSTANT TEXT := '(SELECT farm.archived_farm_ids())::uuid[]';
  rule RECORD; n INTEGER := 0;
BEGIN
  FOR rule IN
    SELECT c.relname AS tbl,
           CASE WHEN c.relname = 'farm_profile' THEN format('id <> ALL (%s)', hidden)
                ELSE format('farm_id IS NULL OR farm_id <> ALL (%s)', hidden) END AS expr
      FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace AND s.nspname = 'farm'
     WHERE c.relkind IN ('r', 'p') AND c.relrowsecurity
       AND c.relname NOT IN ('report')
       AND (c.relname = 'farm_profile'
            OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'farm_id' AND NOT a.attisdropped
                         AND a.atttypid = 'uuid'::regtype))
       AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'farm_archive')
  LOOP
    EXECUTE format('CREATE POLICY farm_archive ON farm.%I AS RESTRICTIVE USING (%s) WITH CHECK (%s)',
                   rule.tbl, rule.expr, rule.expr);
    n := n + 1;
  END LOOP;
  RETURN n;
END $fn$;
SELECT farm.apply_archive_scope();
