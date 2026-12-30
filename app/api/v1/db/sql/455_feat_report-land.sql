-- =============================================================================
-- 455_feat_report-land.sql: the soil and land profile of land a customer does not run.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- The reports themselves are rows in farm.report, like every other report.
-- =============================================================================

-- What the public maps last said about an outline, per customer, so the same outline
-- is not asked for twice and a map that is down does not cost what we already knew.
-- The outline is not kept here, only its fingerprint. Never shared between customers.
CREATE TABLE IF NOT EXISTS farm.report_land_lookup (
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  shape      TEXT NOT NULL,                    -- fingerprint of the outline these answers are about
  soil       JSONB NULL,                       -- { data, at } or { none: reason, at }; NULL: never answered
  crops      JSONB NULL,
  terrain    JSONB NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, shape)
);
-- Set while one report is asking the maps about this outline, so a second report for the
-- same outline waits for those answers instead of asking (and paying for the asking) again.
ALTER TABLE farm.report_land_lookup ADD COLUMN IF NOT EXISTS working_since TIMESTAMPTZ NULL;
ALTER TABLE farm.report_land_lookup ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.report_land_lookup;
CREATE POLICY tenant_iso ON farm.report_land_lookup
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Soil, slope, drainage and crop history for land you do not run. Draw or paste its outline and get a report to keep and share.',
  limits_text = 'From public maps, not measured on the land, and nobody visits it. Soil and drainage are the survey''s description of each mapped area and do not replace a soil test; drainage does not show tile drains or ditches. Crop history is read from satellites by USDA: the main crops of a state are usually 85 to 95% right, other crops less. Slope does not show terraces. United States only. Outlines up to 60,000 acres and about 20 miles across. A map that cannot be reached is left out and named in the report.'
 WHERE id = 'report.land' AND NOT built;
-- No "tests" evidence is recorded here, on purpose: the owner records it on the control page
-- after reading the test run in docs/features/report-land.md. Until then this cannot be
-- switched on, which is right.
