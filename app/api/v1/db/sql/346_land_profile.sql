-- =============================================================================
-- 346_land_profile.sql: soil, crop history and slope for each outline.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.land_profile (
  outline_id    UUID PRIMARY KEY,               -- a zone, or the farm itself while it has no zones
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  shape         TEXT NOT NULL,                  -- fingerprint of the outline these facts are about
  soil          JSONB NULL,                     -- { data } or { none: reason } or { failed: true }
  crops         JSONB NULL,
  terrain       JSONB NULL,
  next_try_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  working_since TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS land_profile_farm_idx ON farm.land_profile (tenant_id, farm_id);
ALTER TABLE farm.land_profile ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.land_profile;
CREATE POLICY tenant_iso ON farm.land_profile
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true, summary = 'Soil, slope and crop history for each field.',
  limits_text = 'Farms in the United States only. From public maps, not from your land: soil was surveyed for planning, not for single spots.'
 WHERE id = 'scan.land' AND NOT built;
UPDATE platform.capability SET built = true,
  limits_text = 'From public maps, not measured on your land. Soil is the survey''s description of each mapped area and does not replace a soil test. Crop history is read from satellites by USDA: about 9 in 10 right for corn and soybeans, less for other crops. Slope does not show terraces or ditches. United States only.'
 WHERE id = 'land-profile' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.land','tests','Land reader and source tests, 2026-12-17.'),
('land-profile','tests','Land profile tests, 2026-12-17.')
ON CONFLICT DO NOTHING;
