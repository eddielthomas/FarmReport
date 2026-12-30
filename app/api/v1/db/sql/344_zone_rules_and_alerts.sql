-- =============================================================================
-- 344_zone_rules_and_alerts.sql: what counts as a problem in a zone, and telling people.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- No row means the zone uses the setting chosen when it was drawn (zone.intent).
CREATE TABLE IF NOT EXISTS farm.zone_rule (
  zone_id     UUID PRIMARY KEY REFERENCES farm.zone(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('off', 'big', 'normal', 'small')),
  minimum     NUMERIC NULL CHECK (minimum > 0 AND minimum < 1),
  quiet_until DATE NULL,             -- harvest or other planned work: no new alerts up to and including this day
  updated_by  UUID NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zone_rule_farm_idx ON farm.zone_rule (tenant_id, farm_id);
ALTER TABLE farm.zone_rule ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.zone_rule;
CREATE POLICY tenant_iso ON farm.zone_rule
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.alert
  ADD COLUMN IF NOT EXISTS closed_at     TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS closed_by     UUID NULL,
  ADD COLUMN IF NOT EXISTS close_reason  TEXT NULL,
  ADD COLUMN IF NOT EXISTS close_note    TEXT NULL,
  -- After this alert closed, only readings later than this can start another one.
  ADD COLUMN IF NOT EXISTS baseline_from TIMESTAMPTZ NULL;
-- One live alert per zone, whichever process gets there first.
CREATE UNIQUE INDEX IF NOT EXISTS farm_alert_one_live_per_zone
  ON farm.alert (zone_id) WHERE status IN ('open', 'ack') AND category IN ('greenness-drop', 'below-minimum');

ALTER TABLE iam.user_email_pref DROP CONSTRAINT IF EXISTS user_email_pref_kind_check;
ALTER TABLE iam.user_email_pref ADD CONSTRAINT user_email_pref_kind_check
  CHECK (kind IN ('lead_created','lead_status_changed','meeting_scheduled','case_assigned','chat_alert','farm_alert'));

UPDATE platform.capability SET built = true,
  summary = 'Choose how big a drop in greenness matters in each zone, and when to stay quiet.',
  limits_text = 'Rules watch greenness only. Water, pests and equipment are not checked.'
 WHERE id = 'zone-rules' AND NOT built;
UPDATE platform.capability SET built = true,
  summary = 'A message when a zone loses greenness, once two clear satellite passes agree.',
  limits_text = 'Needs two clear passes, so an alert can come days or weeks after the change, later when it is cloudy. It shows that greenness fell, not why: ripening, harvest, mowing, dry soil, pests and disease can look the same.'
 WHERE id = 'change-alerts' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('zone-rules','tests','Zone rule and alert tests, 2026-12-17.'),
('change-alerts','tests','Zone rule and alert tests, 2026-12-17.')
ON CONFLICT DO NOTHING;
