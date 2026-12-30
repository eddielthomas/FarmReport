-- =============================================================================
-- 420_feat_stewardship.sql: green cover between one cash crop and the next.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- When a zone's cash crop came off and when the next one goes in, for one season.
-- A season is named by the year the cash crop came off. No row means the default
-- dates in farm/features/stewardship/rules.mjs, and the page says they are defaults.
CREATE TABLE IF NOT EXISTS farm.stewardship_window (
  zone_id    UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  season     INTEGER NOT NULL CHECK (season BETWEEN 2016 AND 2100),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  cash_off   DATE NOT NULL,
  next_in    DATE NOT NULL,
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (zone_id, season),
  CHECK (EXTRACT(YEAR FROM cash_off) = season),
  CHECK (next_in > cash_off AND next_in - cash_off <= 366)
);
CREATE INDEX IF NOT EXISTS stewardship_window_farm_idx ON farm.stewardship_window (tenant_id, farm_id, season);

ALTER TABLE farm.stewardship_window ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.stewardship_window;
CREATE POLICY tenant_iso ON farm.stewardship_window
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Satellite evidence of green cover on each zone between one cash crop and the next.',
  limits_text = 'It shows that a zone was green between the dates you give, not which plant it was: a sown cover crop, weeds, volunteer grain and winter wheat look alike. It cannot tell whether anything was sown. It says nothing about tillage or any other practice. Clouds and snow hide the ground, so some seasons cannot be judged. The greenness line (0.40) is a starting point and has not been checked on your farm.'
 WHERE id = 'stewardship' AND NOT built;
UPDATE platform.capability SET built = true,
  summary = 'The green-cover evidence for every zone of a farm for one season, as a document you can share.',
  limits_text = 'Evidence from satellite readings, not a certificate, an inspection or a verification. It covers green cover only: not tillage or other practices. It cannot tell which plant was green or whether it was sown. The dates come from you and are not checked.'
 WHERE id = 'report.verification' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('stewardship', 'tests', 'Green-cover rule tests (48) and API tests (22) on a real database, 2026-12-18.'),
('report.verification', 'tests', 'Green-cover report tests: body, wording, sharing, charging and refused input, 2026-12-18.')
ON CONFLICT DO NOTHING;
