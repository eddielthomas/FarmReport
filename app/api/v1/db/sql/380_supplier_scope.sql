-- =============================================================================
-- 380_supplier_scope.sql: people who see only one supplier's farms.
-- -----------------------------------------------------------------------------
-- A buyer's account holds many suppliers. A person's membership may name one of them
-- (iam.user_profile.supplier_id). Such a person sees and changes only the farms of that
-- supplier, and everything held about those farms. No supplier named: nothing changes.
--
-- withTenantConn (db/pool.mjs) puts the person's supplier in `rwr.supplier_id` for the
-- transaction ('' when none). The policies below are RESTRICTIVE: they are added to the
-- tenant policies every table already has, so they can only take rows away.
--
-- Tables added later by features are covered by farm.apply_supplier_scope(), which the
-- migration runner calls after every run. Notes: docs/core/suppliers.md. Safe to re-run.
-- =============================================================================

-- The supplier a person is limited to, or NULL for the whole account.
CREATE OR REPLACE FUNCTION farm.scope_supplier() RETURNS uuid
  LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('rwr.supplier_id', true), '')::uuid $$;

-- --- the membership ---------------------------------------------------------------
DO $$ BEGIN
  ALTER TABLE farm.supplier ADD CONSTRAINT supplier_tenant_id_uq UNIQUE (tenant_id, id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;

ALTER TABLE iam.user_profile ADD COLUMN IF NOT EXISTS supplier_id UUID NULL;
DO $$ BEGIN
  -- The supplier must be this account's. A supplier with people limited to it cannot be deleted.
  ALTER TABLE iam.user_profile ADD CONSTRAINT user_profile_supplier_fk
    FOREIGN KEY (tenant_id, supplier_id) REFERENCES farm.supplier (tenant_id, id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  -- Owners manage people and billing, and staff serve every customer: never limited.
  ALTER TABLE iam.user_profile ADD CONSTRAINT user_profile_supplier_not_owner
    CHECK (supplier_id IS NULL OR NOT (roles && ARRAY['account:owner', 'platform:admin']));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS user_profile_supplier_idx ON iam.user_profile (tenant_id, supplier_id) WHERE supplier_id IS NOT NULL;

-- --- reports and schedules: whose they are ------------------------------------------
-- whole_account: holds the whole account's figures (account reports made by someone who
-- sees everything, and the executive summary). Never shown to a limited person.
-- supplier_id: an account report made by a limited person covers only this supplier.
ALTER TABLE farm.report
  ADD COLUMN IF NOT EXISTS whole_account BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS supplier_id UUID NULL REFERENCES farm.supplier(id) ON DELETE SET NULL;
UPDATE farm.report SET whole_account = true
 WHERE NOT whole_account AND supplier_id IS NULL AND (farm_id IS NULL OR sections->>'kind' = 'executive-monthly');

ALTER TABLE farm.report_schedule
  ADD COLUMN IF NOT EXISTS whole_account BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS supplier_id UUID NULL REFERENCES farm.supplier(id) ON DELETE CASCADE;
UPDATE farm.report_schedule SET whole_account = true
 WHERE NOT whole_account AND supplier_id IS NULL AND (farm_id IS NULL OR report_type = 'executive-monthly');
-- One live schedule per farm (or account), report and supplier.
DROP INDEX IF EXISTS farm.report_schedule_one_live;
CREATE UNIQUE INDEX IF NOT EXISTS report_schedule_one_live_v2
  ON farm.report_schedule (tenant_id, COALESCE(farm_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type,
                           COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE active;

-- --- the policies -------------------------------------------------------------------
-- (SELECT farm.scope_supplier()) is worked out once per statement, not once per row.
-- Tables named here get their own rule; every other farm table that holds a farm's data
-- by farm_id gets the general one. Feature tables made by later migrations are covered by
-- the runner calling this again after every run. A table with no row security at all is
-- left alone: that is a tenant leak to fix first, and tests/integration/suppliers.test.mjs
-- fails on it.
CREATE OR REPLACE FUNCTION farm.apply_supplier_scope() RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE
  me CONSTANT TEXT := '(SELECT farm.scope_supplier())';
  farms TEXT; regions TEXT; rule RECORD; n INTEGER := 0;
BEGIN
  farms := format('SELECT f.id FROM farm.farm_profile f WHERE f.supplier_id = %s', me);
  regions := format('SELECT s.sourcing_region_id FROM farm.supplier s WHERE s.id = %s', me);
  FOR rule IN
    WITH own(tbl, expr) AS (VALUES
      ('farm_profile',     format('supplier_id = %s', me)),
      ('supplier',         format('id = %s', me)),
      ('sourcing_region',  format('id IN (%s)', regions)),
      ('region_outlook',   format('region_id IN (%s)', regions)),
      ('disruption_alert', format('supplier_id = %s', me)),
      ('risk_score',       format('(subject_type = ''farm'' AND subject_id IN (%s)) OR (subject_type = ''supplier'' AND subject_id = %s)', farms, me)),
      ('yield_at_risk',    format('(subject_type = ''farm'' AND subject_id IN (%s)) OR (subject_type = ''supplier'' AND subject_id = %s)', farms, me)),
      ('report',           format('NOT whole_account AND (farm_id IN (%s) OR (farm_id IS NULL AND supplier_id = %s))', farms, me)),
      ('report_schedule',  format('NOT whole_account AND (farm_id IN (%s) OR (farm_id IS NULL AND supplier_id = %s))', farms, me)),
      ('report_share',     'report_id IN (SELECT r.id FROM farm.report r)'))   -- the report's own policies decide
    SELECT c.relname AS tbl, COALESCE(o.expr, format('farm_id IN (%s)', farms)) AS expr
      FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace AND s.nspname = 'farm'
      LEFT JOIN own o ON o.tbl = c.relname
     WHERE c.relkind IN ('r', 'p') AND c.relrowsecurity
       AND (o.tbl IS NOT NULL OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'farm_id' AND NOT a.attisdropped))
       AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'supplier_scope')
  LOOP
    EXECUTE format('CREATE POLICY supplier_scope ON farm.%I AS RESTRICTIVE USING (%s IS NULL OR (%s)) WITH CHECK (%s IS NULL OR (%s))',
                   rule.tbl, me, rule.expr, me, rule.expr);
    n := n + 1;
  END LOOP;
  RETURN n;
END $fn$;
SELECT farm.apply_supplier_scope();

-- Credits set aside (billing.credit_hold) name the farm the work was for. A limited person
-- sees the holds of their own farms and the account's (no farm). The balance is kept in
-- billing.credit_lot, which names no farm, so no sum a limited person relies on changes.
-- With no WITH CHECK the same rule applies to writes: holds are only made for a farm the
-- person can already see.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'billing.credit_hold'::regclass AND polname = 'supplier_scope') THEN
    CREATE POLICY supplier_scope ON billing.credit_hold AS RESTRICTIVE
      USING ((SELECT farm.scope_supplier()) IS NULL OR farm_id IS NULL
             OR farm_id IN (SELECT f.id FROM farm.farm_profile f WHERE f.supplier_id = (SELECT farm.scope_supplier())));
  END IF;
END $$;
