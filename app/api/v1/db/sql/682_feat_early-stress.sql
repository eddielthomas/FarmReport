-- =============================================================================
-- 682_feat_early-stress.sql: Early stress is built (RF2 innovation 9, 2026-12-29).
-- -----------------------------------------------------------------------------
-- It reads what is stored already: the science team's checked heat contrast per zone
-- (farm.science_estimate, kind 'thermal_contrast_k', 662) and crop health's greenness
-- readings. The only table is the required review:
--
--   farm.early_stress_review  an owner's or manager's decision on one offer to look at a zone
--                             (inspect, or set aside), then what was found (stress seen,
--                             nothing wrong, could not tell). `shown` is the offer exactly as
--                             it was on screen, so what was found is compared with what was
--                             claimed before anyone looked: the blinded field reports the
--                             lead times must be tested against before this is switched on.
-- It has farm_id, so the supplier rule (380, applied again after every migration run) covers
-- it. Nothing here triggers or changes irrigation, and nothing is alerted or sent.
-- Code: api/v1/farm/features/early-stress/. Notes: docs/features/early-stress.md
-- Additive and safe to re-run. Never sets state: switching on is the owner's decision.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.early_stress_review (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id       UUID NULL REFERENCES farm.zone(id) ON DELETE SET NULL,   -- kept as a record when the zone is removed
  episode_start DATE NOT NULL,                                          -- the warm day the offer is about
  through_day   DATE NOT NULL,                                          -- its newest warm reading when reviewed
  state         TEXT NOT NULL CHECK (state IN ('holding', 'came_before')),
  origin        TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  shown         JSONB NOT NULL CHECK (jsonb_typeof(shown) = 'object' AND octet_length(shown::text) <= 32000),
  decision      TEXT NOT NULL CHECK (decision IN ('inspect', 'set_aside')),
  decided_by    UUID NULL,
  decided_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  outcome       TEXT NULL CHECK (outcome IS NULL OR outcome IN ('found', 'normal', 'unknown')),
  outcome_by    UUID NULL,
  outcome_at    TIMESTAMPTZ NULL,
  CHECK (outcome IS NULL OR decision = 'inspect'),
  CHECK ((outcome IS NULL) = (outcome_at IS NULL)),
  UNIQUE (tenant_id, zone_id, episode_start, through_day, state)
);
CREATE INDEX IF NOT EXISTS early_stress_review_farm_idx ON farm.early_stress_review (tenant_id, farm_id);

ALTER TABLE farm.early_stress_review ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.early_stress_review;
CREATE POLICY tenant_iso ON farm.early_stress_review
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Zones where a checked heat reading came before their greenness fell, or came while it still holds, offered for a look on the ground, with the lead times seen so far. Needs checking before use: not yet validated against field reports.',
  limits_text = 'Shows only heat figures our science team has checked; until then nothing is shown, and a missing figure is not an all-clear. Today none is checked: the current science export holds no validated satellite heat figure at zone scale. Needs the farm''s data agreement. Greenness is compared with your other zones of the same kind on the same day where there are at least two; otherwise with the zone''s own readings, which is not adjusted for crop stage and is said so. Lead times are what was seen on this farm, listed one by one: not a forecast. Not yet validated against field reports: every offer must be reviewed by an owner or manager first. It is a reason to look, never a reason to change watering on its own, and it never controls irrigation. The settings (+2 K, 0.10 lower on two clear passes, 45 days) are provisional. Report.Farm processes no images itself.'
 WHERE id = 'early-stress' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('early-stress', 'tests', 'Early stress rule and API tests on made-up readings and the Pivot 07 simulated example, 2026-12-29.') ON CONFLICT DO NOTHING;
