-- =============================================================================
-- 658_feat_water-iq.sql: WaterIQ, metered irrigation water with rain and probe context (RF2).
-- -----------------------------------------------------------------------------
-- Reads the readings of 657 (farm-instruments). Adds one table: the wetted area a person
-- has checked for a zone. Applied depth (inches) is shown only when one is stored; the
-- RF2 board: "Show applied mm only with verified wetted area".
-- Only adds. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.water_wetted_area (
  zone_id      UUID PRIMARY KEY REFERENCES farm.zone(id) ON DELETE CASCADE,
  tenant_id    UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id      UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  area_m2      DOUBLE PRECISION NOT NULL CHECK (area_m2 > 0 AND area_m2 <= 1e9),
  method       TEXT NOT NULL CHECK (char_length(method) BETWEEN 3 AND 200),   -- how it was checked, in the person's words
  verified_by  UUID NULL,
  verified_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS water_wetted_area_farm_idx ON farm.water_wetted_area (tenant_id, farm_id);

ALTER TABLE farm.water_wetted_area ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.water_wetted_area;
CREATE POLICY tenant_iso ON farm.water_wetted_area
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'How much water your meters delivered to each zone in a period, in gallons, beside the rain and what your soil probes read.',
  limits_text = 'Needs the farm''s data agreement and meter records brought in with Farm instruments. Shows only what the meters recorded: a reading that failed leaves the total unknown, never zero. Applied inches only for zones with a wetted area someone has checked. It does not say whether water was lost, wasted or enough for the crop.'
 WHERE id = 'water-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('water-iq', 'tests', 'WaterIQ unit and integration tests, 2026-12-23.') ON CONFLICT DO NOTHING;
