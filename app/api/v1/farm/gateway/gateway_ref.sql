-- =============================================================================
-- Proposed migration for the gateway relay: which customer an AOI or job id
-- belongs to. NOT run by the migration runner from here (it reads db/sql only):
-- the platform copies this file into app/api/v1/db/sql/ under the number it
-- chooses. Until then the relay keeps the same record in its own memory (lost on
-- restart). Used by app/api/v1/farm/gateway/owners.mjs; see docs/core/relay.md.
--
-- A row is written after the gateway says yes to /farm/gw/aoi/from-geom, /scan or
-- /vision/* and names an AOI or job id. Twin, job and job-event reads, and a scan
-- naming an aoi_id, are answered 404 unless the asking customer has the row.
-- supplier_id: set when the person who started it is limited to one supplier, so
-- people limited to another supplier cannot read it.
-- Additive and safe to run twice.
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

COMMENT ON TABLE farm.gateway_ref IS
  'Which customer registered an AOI or started a job on the AlphaGeo gateway, so the '
  'relay can refuse another customer''s ids (docs/core/relay.md).';
