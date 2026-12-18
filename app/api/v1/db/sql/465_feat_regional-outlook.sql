-- =============================================================================
-- 465_feat_regional-outlook.sql: drought and the month ahead for each sourcing region.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- The latest picture of one sourcing region. A failed refresh keeps what was there.
CREATE TABLE IF NOT EXISTS farm.region_outlook (
  region_id   UUID PRIMARY KEY REFERENCES farm.sourcing_region(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  shape       TEXT NOT NULL,           -- fingerprint of the outline and centre these facts are about
  counties    JSONB NULL,              -- [{ fips, name, state, share }]. [] is outside the United States, NULL is not looked up yet
  covered     DOUBLE PRECISION NULL,   -- how much of the outline lies in US counties, 0 to 1
  located_at  TIMESTAMPTZ NULL,
  drought     JSONB NULL,              -- summarize() in farm/features/regional-outlook/rules.mjs
  outlook     JSONB NULL,              -- joinOutlook() in the same file
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error       TEXT NULL                -- for staff: what failed last time, never shown to customers
);
CREATE INDEX IF NOT EXISTS region_outlook_due_idx ON farm.region_outlook (next_try_at);
CREATE INDEX IF NOT EXISTS region_outlook_tenant_idx ON farm.region_outlook (tenant_id);

ALTER TABLE farm.region_outlook ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.region_outlook;
CREATE POLICY tenant_iso ON farm.region_outlook
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Drought across each sourcing region and how it changed in a month, with NOAA''s outlook for the month ahead.',
  limits_text = 'Regions in the United States only. Drought is added up from the U.S. Drought Monitor''s weekly county numbers, weighted by how much of the region lies in each county, so it cannot see differences inside a county. The outlook is NOAA''s forecast of which way the coming month leans, read at the centre of the region: it is not a forecast of amounts and it can be wrong. Some places, such as Hawaii, have drought numbers but no monthly outlook. Says nothing about any single farm.'
 WHERE id = 'scan.regional' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.regional', 'tests', 'Regional outlook rule and API tests against stand-in sources, 2026-12-18.') ON CONFLICT DO NOTHING;
