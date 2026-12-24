-- =============================================================================
-- 666_feat_review-drafts.sql: notification drafts held for review (RF2, 2026-12-23).
-- -----------------------------------------------------------------------------
-- farm.review_draft        one draft per farm, zone, rule and day, built from an open
--                          alert. Never sent: there is no sender. Status is draft,
--                          accepted or dismissed; only owners and managers change it.
-- farm.review_draft_state  the cooldown state per customer and farm: the last day each
--                          rule on each zone was drafted (zone_key '' = whole farm).
-- The 14-day freshness and 7-day cooldown are the RF2 kit's rehearsal defaults
-- (features/review-drafts/rules.mjs). Additive and safe to re-run. Never sets state.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.review_draft (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id     UUID NULL REFERENCES farm.zone(id) ON DELETE SET NULL,
  alert_id    UUID NULL REFERENCES farm.alert(id) ON DELETE SET NULL,
  draft_key   TEXT NOT NULL CHECK (draft_key ~ '^[0-9a-f]{64}$'),
  rule        TEXT NOT NULL CHECK (length(rule) BETWEEN 1 AND 80),
  day         DATE NOT NULL,                       -- the alert's day on the farm's clock
  severity    TEXT NULL CHECK (severity IS NULL OR length(severity) <= 20),
  title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body        TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 600),   -- no coordinates
  origin      TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'accepted', 'dismissed')),
  decided_by  UUID NULL,
  decided_at  TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, farm_id, draft_key)
);
CREATE INDEX IF NOT EXISTS review_draft_farm_idx ON farm.review_draft (tenant_id, farm_id, day DESC);

ALTER TABLE farm.review_draft ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.review_draft;
CREATE POLICY tenant_iso ON farm.review_draft
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.review_draft_state (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_key    TEXT NOT NULL CHECK (zone_key = '' OR zone_key ~ '^[0-9a-f-]{36}$'),
  rule        TEXT NOT NULL CHECK (length(rule) BETWEEN 1 AND 80),
  last_day    DATE NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, farm_id, zone_key, rule)
);

ALTER TABLE farm.review_draft_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.review_draft_state;
CREATE POLICY tenant_iso ON farm.review_draft_state
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Drafts of the notifications Report.Farm would send about your open alerts, held for you to review. Nothing is sent.',
  limits_text = 'Review only: no email, text or webhook is ever sent from here. Drafts come from open alerts only. Rehearsal settings: alerts older than 14 days are left out and the same kind of alert on the same zone is drafted at most once in 7 days; these are starting points, not tuned for your farm. Messages leave out locations. Accepting a draft records your decision and sends nothing.'
 WHERE id = 'review-drafts' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('review-drafts', 'tests', 'Notification draft tests (tests/unit/review-drafts.test.mjs, tests/integration/review-drafts.test.mjs), 2026-12-23.')
ON CONFLICT DO NOTHING;
