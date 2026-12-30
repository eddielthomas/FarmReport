-- =============================================================================
-- 415_feat_irrigation-planning.sql: the crop and growth stage chosen for each zone.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- The estimate itself is not stored: it is worked out from the forecast each time.
-- =============================================================================

-- No row means nobody has said what grows in the zone, so it gets no estimate.
CREATE TABLE IF NOT EXISTS farm.irrigation_zone (
  zone_id    UUID PRIMARY KEY REFERENCES farm.zone(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  crop       TEXT NOT NULL CHECK (crop ~ '^[a-z][a-z0-9-]{1,40}$'),        -- a key of CROPS in the feature's crops.mjs
  stage      TEXT NOT NULL CHECK (stage IN ('initial', 'development', 'mid', 'late')),
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()                            -- when the choice last changed
);
CREATE INDEX IF NOT EXISTS irrigation_zone_farm_idx ON farm.irrigation_zone (tenant_id, farm_id);
ALTER TABLE farm.irrigation_zone ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.irrigation_zone;
CREATE POLICY tenant_iso ON farm.irrigation_zone
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The catalogue listed this as needing the water-use scan (scan.thermal), which is not
-- built. What is built here uses only the forecast, so it depends on scan.weather alone.
UPDATE platform.capability SET built = true, depends_on = '{scan.weather}',
  summary = 'An estimate of how much water each zone''s crop will use over the next seven days, worked out from the forecast.',
  limits_text = 'An estimate from a forecast, not a measurement: measured water use is not included. It does not know your irrigation system, what you have already applied or how wet the soil is. It works from temperature alone, so it can read high in humid weather and low in wind. Farms in the United States only.'
 WHERE id = 'irrigation-planning' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('irrigation-planning', 'tests', 'Irrigation planning rule tests against FAO-56 Examples 8 and 20, and API tests, 2026-12-18.')
ON CONFLICT DO NOTHING;
