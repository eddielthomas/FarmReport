-- =============================================================================
-- 405_feat_action-cards.sql: what people checked about an alert, what they wrote
-- down, and what an acre is worth to them.
-- -----------------------------------------------------------------------------
-- The checklists themselves are code (farm/features/action-cards/checklists.mjs).
-- Built, not switched on: that is done from the control page. Written to be safe to
-- re-run.
-- =============================================================================

-- A row means the step is ticked, by whom and when. Unticking removes the row; the
-- audit log keeps both. `step` is a key from the checklist of the alert's kind.
CREATE TABLE IF NOT EXISTS farm.action_card_step (
  alert_id  UUID NOT NULL REFERENCES farm.alert(id) ON DELETE CASCADE,
  step      TEXT NOT NULL CHECK (step ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  tenant_id UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id   UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  done_by   UUID NULL,                          -- NULL: Report.Farm staff
  done_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, step)
);
CREATE INDEX IF NOT EXISTS action_card_step_tenant_idx ON farm.action_card_step (tenant_id, alert_id);

ALTER TABLE farm.action_card_step ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.action_card_step;
CREATE POLICY tenant_iso ON farm.action_card_step
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- Notes are only ever added, never changed or removed.
CREATE TABLE IF NOT EXISTS farm.action_card_note (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  alert_id   UUID NOT NULL REFERENCES farm.alert(id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  written_by UUID NULL,                         -- NULL: Report.Farm staff
  written_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS action_card_note_alert_idx ON farm.action_card_note (tenant_id, alert_id, written_at);

ALTER TABLE farm.action_card_note ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.action_card_note;
CREATE POLICY tenant_iso ON farm.action_card_note
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- A value per acre, in US dollars, that the customer typed in. With a zone it is that
-- zone's figure; without one it is the farm's, used by zones that have none of their
-- own. No row means no figure, and then nothing about money is shown.
CREATE TABLE IF NOT EXISTS farm.action_card_value (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id      UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id      UUID NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  usd_per_acre NUMERIC(12,2) NOT NULL CHECK (usd_per_acre > 0 AND usd_per_acre <= 1000000),
  updated_by   UUID NULL,                       -- NULL: Report.Farm staff
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS action_card_value_one_per_farm ON farm.action_card_value (farm_id) WHERE zone_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS action_card_value_one_per_zone ON farm.action_card_value (zone_id) WHERE zone_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS action_card_value_farm_idx ON farm.action_card_value (tenant_id, farm_id);

ALTER TABLE farm.action_card_value ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.action_card_value;
CREATE POLICY tenant_iso ON farm.action_card_value
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'For each open alert, a short list of things to check on the ground, a place to tick them off and leave notes, and what is at stake by your own figure.',
  limits_text = 'The checks are general and come from university extension guidance. They are not advice for your crop: they do not say what is wrong or what to apply. What is at stake is the zone''s acres times a value per acre you type in yourself. It is not a forecast of loss, and it is not shown for alerts about a whole farm.'
 WHERE id = 'action-cards' AND NOT built;
-- No evidence is recorded for the tests gate here: the owner records it from the
-- control page. The API tests passed on 2026-12-18 (31 of 31), including running this
-- file twice:
--   node scripts/dev/test.mjs --features action-cards tests/integration/action-cards.test.mjs
