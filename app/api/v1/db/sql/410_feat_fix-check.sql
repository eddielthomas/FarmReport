-- =============================================================================
-- 410_feat_fix-check.sql: what people did in a zone, so before and after can be compared.
-- -----------------------------------------------------------------------------
-- Only the action is stored. The verdict is worked out from the zone's greenness
-- readings each time it is shown (farm/features/fix-check/rules.mjs), so it can never
-- disagree with the readings.
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.fix_check_action (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id    UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  acted_on   DATE NOT NULL,                       -- the day at the farm, not a moment
  what       TEXT NOT NULL CHECK (length(what) BETWEEN 1 AND 300),
  -- Set when it was made by closing an alert as "dealt with". Not a foreign key: the
  -- action stays when the alert is deleted.
  alert_id   UUID NULL,
  created_by UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Removed actions are kept, so an alert's event arriving again does not bring one back.
  removed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS fix_check_action_farm_idx ON farm.fix_check_action (tenant_id, farm_id, acted_on DESC);
-- An alert makes one action, however often its event arrives.
CREATE UNIQUE INDEX IF NOT EXISTS fix_check_action_one_per_alert ON farm.fix_check_action (alert_id) WHERE alert_id IS NOT NULL;
-- The same entry saved twice is one entry.
CREATE UNIQUE INDEX IF NOT EXISTS fix_check_action_no_double
  ON farm.fix_check_action (zone_id, acted_on, md5(what)) WHERE alert_id IS NULL AND removed_at IS NULL;

ALTER TABLE farm.fix_check_action ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.fix_check_action;
CREATE POLICY tenant_iso ON farm.fix_check_action
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Record what you did in a zone, and see how its greenness compares before and after.',
  limits_text = 'Compares greenness only. It needs two clear satellite passes after the action, so an answer can take weeks, longer when it is cloudy. It cannot tell what caused a change: weather and the season change greenness too. The levels it uses have not been checked on real farms.'
 WHERE id = 'fix-check' AND NOT built;
-- The 'tests' evidence is recorded in 411_feat_fix-check__more.sql.
