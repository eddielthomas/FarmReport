-- =============================================================================
-- 392: which customer an AOI or job id on the AlphaGeo gateway belongs to.
-- Proposed by the relay package as app/api/v1/farm/gateway/gateway_ref.sql (kept there
-- as its notes); this is the copy the migration runner applies.
--
-- The gateway does not scope twins, jobs or job events by customer. The relay
-- (app/api/v1/farm/gateway/owners.mjs) writes a row after the gateway says yes to
-- /farm/gw/aoi/from-geom, /scan or /vision/* and names an AOI or job id. Twin, job and
-- job-event reads, and a scan naming an aoi_id, are answered 404 unless the asking
-- customer has the row. Until this table existed the record was kept in memory only,
-- so a restart cost customers access to their own scans and outlines.
-- supplier_id: set when the person who started it is limited to one supplier, so
-- people limited to another supplier cannot read it.
-- Additive and safe to run twice. Notes: docs/core/relay.md, docs/core/join-data.md.
-- =============================================================================
CREATE TABLE IF NOT EXISTS farm.gateway_ref (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('aoi', 'job')),
  ref         TEXT NOT NULL CHECK (ref ~ '^[A-Za-z0-9_.:-]{1,128}$' AND ref NOT IN ('.', '..')),
  supplier_id UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, ref)
);

ALTER TABLE farm.gateway_ref ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.gateway_ref;
CREATE POLICY tenant_iso ON farm.gateway_ref
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- A person limited to one supplier (380_supplier_scope.sql) sees and writes only the ids
-- someone limited to that same supplier recorded, as owners.mjs already asks. This table
-- has no farm_id, so farm.apply_supplier_scope() does not cover it: said here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'farm.gateway_ref'::regclass AND polname = 'supplier_scope') THEN
    CREATE POLICY supplier_scope ON farm.gateway_ref AS RESTRICTIVE
      USING ((SELECT farm.scope_supplier()) IS NULL OR supplier_id = (SELECT farm.scope_supplier()))
      WITH CHECK ((SELECT farm.scope_supplier()) IS NULL OR supplier_id = (SELECT farm.scope_supplier()));
  END IF;
END $$;

-- Customer connections (farm_app) read and add rows; 330's default privileges give the
-- same when this runs as the schema's owner. Said here so it holds either way.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON farm.gateway_ref TO farm_app;
  END IF;
END $$;

COMMENT ON TABLE farm.gateway_ref IS
  'Which customer registered an AOI or started a job on the AlphaGeo gateway, so the '
  'relay can refuse another customer''s ids (docs/core/relay.md).';
