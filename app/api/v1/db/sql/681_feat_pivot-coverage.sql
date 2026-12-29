-- =============================================================================
-- 681_feat_pivot-coverage.sql: Pivot coverage is built (RF2 innovation 4, 2026-12-29).
-- -----------------------------------------------------------------------------
--   farm.pivot_layout          a centre pivot as this feature needs it: its centre and radius
--                              (from a Twin Studio pivot, farm.twin kind 'pivot', or entered
--                              here), the swept arc, sector width, tower distances (wheel
--                              tracks) and ring edges along the arm.
--   farm.pivot_thermal_pass    one satellite pass of per-pixel heat residuals from the AGEO
--                              experimenter (document pivot_thermal_residuals v1, proposed).
--   farm.pivot_thermal_pixel   its pixels. Missing stays NULL with a reason code; never 0.
--   farm.pivot_coverage_review the required review of each check, and what was found.
-- Every table has farm_id, so the supplier rule (380, applied again after every migration
-- run) covers it. The experimenter computes and qualifies the heat figures (decision D1);
-- this app only places them under the pivot and counts repeats.
-- Code: api/v1/farm/features/pivot-coverage/. Notes: docs/features/pivot-coverage.md
-- Additive and safe to re-run. Never sets state: switching on is the owner's decision.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.pivot_layout (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id        UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  twin_id        TEXT NULL CHECK (twin_id IS NULL OR twin_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),   -- farm.twin id; its circle is the shape
  zone_id        UUID NULL REFERENCES farm.zone(id) ON DELETE SET NULL,
  center_lng     DOUBLE PRECISION NULL CHECK (center_lng IS NULL OR center_lng BETWEEN -180 AND 180),
  center_lat     DOUBLE PRECISION NULL CHECK (center_lat IS NULL OR center_lat BETWEEN -90 AND 90),
  radius_m       DOUBLE PRECISION NULL CHECK (radius_m IS NULL OR radius_m BETWEEN 20 AND 1500),
  arc_from_deg   DOUBLE PRECISION NULL CHECK (arc_from_deg IS NULL OR arc_from_deg BETWEEN 0 AND 360),
  arc_to_deg     DOUBLE PRECISION NULL CHECK (arc_to_deg IS NULL OR arc_to_deg BETWEEN 0 AND 360),
  sector_deg     DOUBLE PRECISION NOT NULL DEFAULT 30 CHECK (sector_deg BETWEEN 10 AND 90),
  towers_m       DOUBLE PRECISION[] NOT NULL CHECK (cardinality(towers_m) BETWEEN 1 AND 20),
  rings_m        DOUBLE PRECISION[] NULL CHECK (rings_m IS NULL OR cardinality(rings_m) <= 10),
  track_buffer_m DOUBLE PRECISION NOT NULL DEFAULT 10 CHECK (track_buffer_m BETWEEN 0 AND 50),
  created_by     UUID NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by     UUID NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((arc_from_deg IS NULL) = (arc_to_deg IS NULL)),
  -- One source for the shape: a studio pivot, or a centre and radius entered here.
  CHECK ((twin_id IS NOT NULL AND center_lng IS NULL AND center_lat IS NULL AND radius_m IS NULL)
      OR (twin_id IS NULL AND center_lng IS NOT NULL AND center_lat IS NOT NULL AND radius_m IS NOT NULL)),
  UNIQUE (tenant_id, farm_id, name)
);
CREATE INDEX IF NOT EXISTS pivot_layout_farm_idx ON farm.pivot_layout (tenant_id, farm_id);

ALTER TABLE farm.pivot_layout ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pivot_layout;
CREATE POLICY tenant_iso ON farm.pivot_layout
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.pivot_thermal_pass (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id           UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  pass_day          DATE NOT NULL,                              -- the farm's day of the pass
  observed_at       TIMESTAMPTZ NULL,
  sensor            TEXT NULL CHECK (sensor IS NULL OR length(sensor) BETWEEN 1 AND 80),
  pixel_m           DOUBLE PRECISION NOT NULL CHECK (pixel_m BETWEEN 1 AND 1000),   -- native pixel size
  pivot_bearing_deg DOUBLE PRECISION NULL CHECK (pivot_bearing_deg IS NULL OR (pivot_bearing_deg >= 0 AND pivot_bearing_deg < 360)),
  maturity          TEXT NOT NULL CHECK (maturity IN ('DEVELOPMENT_UNVALIDATED', 'RESEARCH_PREVIEW', 'QUALIFIED')),
  origin            TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  contract_version  TEXT NOT NULL CHECK (contract_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  source_digest     TEXT NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  pixel_count       INT NOT NULL CHECK (pixel_count >= 0),
  imported_by       UUID NULL,                                  -- NULL: a staff token with no person
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, farm_id, source_digest)
);
CREATE INDEX IF NOT EXISTS pivot_thermal_pass_farm_idx ON farm.pivot_thermal_pass (tenant_id, farm_id, pass_day DESC);

ALTER TABLE farm.pivot_thermal_pass ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pivot_thermal_pass;
CREATE POLICY tenant_iso ON farm.pivot_thermal_pass
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.pivot_thermal_pixel (
  pass_id       UUID NOT NULL REFERENCES farm.pivot_thermal_pass(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  n             INT NOT NULL CHECK (n >= 0),                    -- its place in the document
  lng           DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  lat           DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  residual_k    DOUBLE PRECISION NULL,                          -- NULL = not available, never 0
  uncertainty_k DOUBLE PRECISION NULL CHECK (uncertainty_k IS NULL OR uncertainty_k > 0),
  mask          TEXT NULL CHECK (mask IS NULL OR mask IN ('track', 'row', 'shadow', 'cloud', 'edge', 'other')),
  null_reason   TEXT NULL CHECK (null_reason IS NULL OR null_reason ~ '^[A-Z0-9_]{1,100}$'),
  PRIMARY KEY (pass_id, n),
  CHECK ((residual_k IS NULL) = (null_reason IS NOT NULL))
);

ALTER TABLE farm.pivot_thermal_pixel ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pivot_thermal_pixel;
CREATE POLICY tenant_iso ON farm.pivot_thermal_pixel
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The required review. A check is shown as "waiting for review" until an owner or manager
-- decides: send someone to look (inspect) or set it aside. After a look, what was found is
-- recorded (fault seen, nothing wrong, could not tell): the field reports these checks must
-- be tested against before the feature is switched on. `shown` is the check exactly as it
-- was on screen when it was reviewed, so a later outcome is compared with what was claimed
-- before anyone looked. One review per check and newest pass judged; a newer pass may be
-- reviewed again. A review belongs to the pivot as it was described then (layout_version):
-- after the rings or sectors are changed, ring 2 may be another stretch of the arm, so old
-- reviews are no longer shown beside the new checks. Deleting a pivot keeps its reviews
-- (layout_id becomes NULL): they are the record of what was claimed and what was found.
CREATE TABLE IF NOT EXISTS farm.pivot_coverage_review (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id        UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  layout_id      UUID NULL REFERENCES farm.pivot_layout(id) ON DELETE SET NULL,
  layout_version TIMESTAMPTZ NOT NULL,                          -- pivot_layout.updated_at when reviewed
  check_key      TEXT NOT NULL CHECK (check_key ~ '^(ring:[0-9]{1,3}|sector:[0-9]{1,3}|part:[0-9]{1,3}:[0-9]{1,3})$'),
  through_day    DATE NOT NULL,                                 -- the newest pass the check rested on
  origin      TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  shown       JSONB NOT NULL CHECK (jsonb_typeof(shown) = 'object' AND octet_length(shown::text) <= 64000),
  decision    TEXT NOT NULL CHECK (decision IN ('inspect', 'set_aside')),
  decided_by  UUID NULL,
  decided_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  outcome     TEXT NULL CHECK (outcome IS NULL OR outcome IN ('found', 'normal', 'unknown')),
  outcome_by  UUID NULL,
  outcome_at  TIMESTAMPTZ NULL,
  CHECK (outcome IS NULL OR decision = 'inspect'),
  CHECK ((outcome IS NULL) = (outcome_at IS NULL)),
  UNIQUE (tenant_id, layout_id, layout_version, check_key, through_day)
);
CREATE INDEX IF NOT EXISTS pivot_coverage_review_farm_idx ON farm.pivot_coverage_review (tenant_id, farm_id);

ALTER TABLE farm.pivot_coverage_review ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pivot_coverage_review;
CREATE POLICY tenant_iso ON farm.pivot_coverage_review
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'For a centre pivot you describe, the parts under it that read warmer than the rest of the pivot pass after pass, with the nozzles or sector settings to check. Needs checking before use: not yet validated against field reports.',
  limits_text = 'Shows only heat figures our science team has checked; until then nothing is shown, and a missing figure is not an all-clear. Today none is checked: the per-pixel pass figures it needs are a proposed format the science team has not yet agreed. Needs the farm''s data agreement, the pivot''s centre, radius and tower distances, and at least 5 comparable passes. Not yet validated against field reports: every check must be reviewed by an owner or manager before anyone acts on it. A warm part is a reason to look, not a diagnosis: it does not say a nozzle is blocked, a leak, crop stress or any loss. Parts smaller than a thermal pixel cannot be judged. The settings (2 K warmer, 3 of the last 5 passes, 60 days) are provisional. Report.Farm processes no images itself and never controls a pivot.'
 WHERE id = 'pivot-coverage' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('pivot-coverage', 'tests', 'Pivot coverage rule and API tests on made-up passes, 2026-12-29.') ON CONFLICT DO NOTHING;
