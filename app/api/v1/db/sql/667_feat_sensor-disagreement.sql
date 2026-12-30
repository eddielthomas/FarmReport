-- =============================================================================
-- 667_feat_sensor-disagreement.sql: a checked electrical soil-moisture estimate beside a
-- soil probe that measures the same soil (RF2 package F).
-- -----------------------------------------------------------------------------
--   farm.sensor_pair  one zone's electrical estimate (farm.science_estimate, kind
--                     'moisture_theta', 662) paired with one soil probe (farm.instrument,
--                     657): the depth the estimate stands for, and in the person's words
--                     why the probe measures the same soil (support). A comparison is made
--                     only for a pair, and only when the probe's depth is that depth.
-- farm.science_estimate has no depth of its own (contract v1), so the depth an estimate
-- stands for is stated here by the person who pairs them, never guessed.
-- Needs the farm's data agreement (farm.farm_consent, 650) to show anything.
-- Only adds. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.sensor_pair (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id             UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id             UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  probe_id            UUID NOT NULL REFERENCES farm.instrument(id) ON DELETE CASCADE,
  estimate_depth_cm   INT NOT NULL CHECK (estimate_depth_cm BETWEEN 1 AND 500),
  support_note        TEXT NOT NULL CHECK (char_length(support_note) BETWEEN 3 AND 300),
  origin              TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  created_by          UUID NULL,                      -- NULL: Report.Farm staff or a demo loader
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One pairing per zone: one estimate per zone and kind is what 662 holds.
CREATE UNIQUE INDEX IF NOT EXISTS sensor_pair_zone_uq ON farm.sensor_pair (tenant_id, zone_id);
CREATE INDEX IF NOT EXISTS sensor_pair_farm_idx ON farm.sensor_pair (tenant_id, farm_id);

ALTER TABLE farm.sensor_pair ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.sensor_pair;
CREATE POLICY tenant_iso ON farm.sensor_pair
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'For each zone where you pair a soil probe with an electrical soil-moisture estimate, both readings side by side on the same day, and a note to check the sensors when they differ by more than 5 percentage points.',
  limits_text = 'Needs the farm''s data agreement, probe records from Farm instruments, an electrical estimate our science team has marked as checked, and a pairing that says which probe measures the same soil at the same depth. Today no estimate is marked as checked, so nothing is compared on a real farm. The 5-point mark is a provisional triage setting. A difference says the two sensors disagree, not which one is right, and never that irrigation should change.'
 WHERE id = 'sensor-disagreement' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('sensor-disagreement', 'tests', 'Sensor disagreement unit and integration tests on made-up readings, 2026-12-23.') ON CONFLICT DO NOTHING;
