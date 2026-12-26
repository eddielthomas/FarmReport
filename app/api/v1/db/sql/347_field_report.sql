-- =============================================================================
-- 347_field_report.sql: sharing a report by link, and one schedule per farm.
-- -----------------------------------------------------------------------------
-- Safe to re-run.
-- =============================================================================

-- A link someone without an account can open. Only the token's hash is kept.
CREATE TABLE IF NOT EXISTS farm.report_share (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  report_id      UUID NOT NULL REFERENCES farm.report(id) ON DELETE CASCADE,
  token_hash     TEXT NOT NULL UNIQUE,
  created_by     UUID NULL REFERENCES iam.user_profile(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ NULL,
  views          INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS report_share_report_idx ON farm.report_share (tenant_id, report_id);
ALTER TABLE farm.report_share ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.report_share;
CREATE POLICY tenant_iso ON farm.report_share
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- Two schedules for one farm would charge twice for the same report. Keep the newest.
UPDATE farm.report_schedule s SET active = false
 WHERE s.active AND EXISTS (SELECT 1 FROM farm.report_schedule n WHERE n.active AND n.tenant_id = s.tenant_id
   AND n.farm_id IS NOT DISTINCT FROM s.farm_id AND n.report_type = s.report_type AND (n.created_at, n.id) > (s.created_at, s.id));
CREATE UNIQUE INDEX IF NOT EXISTS report_schedule_one_active
  ON farm.report_schedule (tenant_id, farm_id, report_type) WHERE active;

UPDATE platform.capability SET name = 'Field report',
  summary = 'One farm on paper: crop health, alerts, weather, soil, slope and crop history for every field. Print it, schedule it or share it by link.',
  limits_text = 'Built from satellites, forecasts and public maps, with each source named. Nothing in it was measured on the ground.'
 WHERE id = 'report.field' AND name = 'Field health snapshot';
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.field','tests','Field report, sharing and schedule tests, 2026-12-17.')
ON CONFLICT DO NOTHING;
