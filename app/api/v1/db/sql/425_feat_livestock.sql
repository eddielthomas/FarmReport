-- =============================================================================
-- 425_feat_livestock.sql: the animals on a farm, and which zones are pasture.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- One row per farm once someone has chosen the animals. No row, or no species, means
-- no heat levels and no heat warnings for that farm.
CREATE TABLE IF NOT EXISTS farm.livestock_farm (
  farm_id       UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  -- A key of SPECIES in features/livestock/rules.mjs. The list lives there, so adding
  -- an animal needs no migration; a key the code no longer knows counts as "not chosen".
  species       TEXT NULL CHECK (species ~ '^[a-z]{1,20}$'),
  alerts_raised INTEGER NOT NULL DEFAULT 0,   -- numbers this farm's heat alerts, so each has its own key
  spell         JSONB NULL,                   -- the hot spell people were last told about: rules.mjs follow()
  updated_by    UUID NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE farm.livestock_farm ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.livestock_farm;
CREATE POLICY tenant_iso ON farm.livestock_farm
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The zones a customer has marked as pasture. A zone that is removed takes its mark with it.
CREATE TABLE IF NOT EXISTS farm.livestock_pasture (
  zone_id    UUID PRIMARY KEY REFERENCES farm.zone(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  marked_by  UUID NULL,
  marked_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS livestock_pasture_farm_idx ON farm.livestock_pasture (tenant_id, farm_id);
ALTER TABLE farm.livestock_pasture ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.livestock_pasture;
CREATE POLICY tenant_iso ON farm.livestock_pasture
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Heat stress levels for your animals from the forecast, a warning up to three days ahead, and the greenness trend of the zones you mark as pasture.',
  limits_text = 'A forecast, not a measurement, and for air in the shade: sun, still air and warm nights are not counted. Beef cattle, dairy cows in milk, sheep and goats only, one kind per farm. It does not estimate forage or grazing days: that needs measurements on your own pasture. Greenness shows plant cover, not how much feed there is. Farms in the United States only.'
 WHERE id = 'livestock' AND NOT built;

-- Unit and integration tests seen to pass on 2026-12-18, after the review fixes.
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('livestock', 'tests', 'Livestock heat and pasture tests (unit 60, integration 25), 2026-12-18.') ON CONFLICT DO NOTHING;
