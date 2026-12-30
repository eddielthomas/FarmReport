-- =============================================================================
-- 683_feat_canal-watch.sql: Canal and grade watch (RF2 board row 10), built and not switched on.
-- -----------------------------------------------------------------------------
-- The customer's canal and ditch inventory, and what they record about it:
--   farm.canal_section       a stretch of canal, lateral, ditch or drain, with its line
--                            (NULL until they add one). A line copied from the Studio keeps
--                            the twin's id and name only as a note: it is a copy, not a link.
--   farm.canal_structure     a headgate, check, turnout, measuring point... on a section.
--   farm.canal_survey_point  one recorded elevation (feet, as entered) of one point.
--   farm.canal_balance       one period's water in, water out and water taken out between
--                            (acre-feet, as entered), with each measurement's stated accuracy.
--                            taken_out_af NULL = not recorded, never zero.
--   farm.canal_survey_plan   a survey someone has planned for a section.
-- Ground movement is read from farm.science_estimate (662, kind los_mm), as ground-iq does.
-- Rows the API writes are origin 'observed'; customers see only those (RF2 contract).
-- Every table has farm_id, so the supplier rule (380) covers it. Only adds; safe to re-run.
-- Never sets state: switching on is the owner's decision.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.canal_section (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id         UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  name            TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind            TEXT NOT NULL CHECK (kind IN ('canal', 'lateral', 'ditch', 'drain')),
  lining          TEXT NOT NULL DEFAULT 'unknown' CHECK (lining IN ('earth', 'concrete', 'pipe', 'other', 'unknown')),
  path            geography(LINESTRING, 4326) NULL,
  path_from       TEXT NULL CHECK (path_from IN ('studio', 'pasted')),
  from_twin_id    TEXT NULL CHECK (from_twin_id IS NULL OR from_twin_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  from_twin_name  TEXT NULL CHECK (from_twin_name IS NULL OR char_length(from_twin_name) <= 200),
  note            TEXT NULL CHECK (note IS NULL OR char_length(note) <= 500),
  created_by      UUID NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      UUID NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((path IS NULL) = (path_from IS NULL)),
  UNIQUE (tenant_id, farm_id, name)
);
CREATE INDEX IF NOT EXISTS canal_section_farm_idx ON farm.canal_section (tenant_id, farm_id);
CREATE INDEX IF NOT EXISTS canal_section_path_idx ON farm.canal_section USING GIST (path);

CREATE TABLE IF NOT EXISTS farm.canal_structure (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  section_id  UUID NULL REFERENCES farm.canal_section(id) ON DELETE SET NULL,
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind        TEXT NOT NULL CHECK (kind IN ('headgate', 'check', 'turnout', 'measuring_point', 'culvert', 'drop', 'siphon', 'bridge', 'other')),
  station_ft  DOUBLE PRECISION NULL CHECK (station_ft IS NULL OR (station_ft >= 0 AND station_ft <= 1e6)),   -- distance along the section from its start
  note        TEXT NULL CHECK (note IS NULL OR char_length(note) <= 500),
  created_by  UUID NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, farm_id, name)
);
CREATE INDEX IF NOT EXISTS canal_structure_farm_idx ON farm.canal_structure (tenant_id, farm_id);

CREATE TABLE IF NOT EXISTS farm.canal_survey_point (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  section_id    UUID NOT NULL REFERENCES farm.canal_section(id) ON DELETE CASCADE,
  point_label   TEXT NOT NULL CHECK (char_length(point_label) BETWEEN 1 AND 40),
  station_ft    DOUBLE PRECISION NULL CHECK (station_ft IS NULL OR (station_ft >= 0 AND station_ft <= 1e6)),
  measured      TEXT NOT NULL CHECK (measured IN ('bed', 'bank', 'water', 'structure')),
  source        TEXT NOT NULL CHECK (source IN ('survey', 'design')),
  elevation_ft  DOUBLE PRECISION NOT NULL CHECK (elevation_ft BETWEEN -1500 AND 30000),
  accuracy_ft   DOUBLE PRECISION NULL CHECK (accuracy_ft IS NULL OR (accuracy_ft > 0 AND accuracy_ft <= 50)),   -- NULL: not stated, so never compared
  datum         TEXT NOT NULL CHECK (char_length(datum) BETWEEN 1 AND 40),
  surveyed_on   DATE NOT NULL,
  method        TEXT NULL CHECK (method IS NULL OR char_length(method) <= 200),
  origin        TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  entered_by    UUID NULL,
  entered_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, section_id, point_label, measured, source, datum, surveyed_on)
);
CREATE INDEX IF NOT EXISTS canal_survey_point_farm_idx ON farm.canal_survey_point (tenant_id, farm_id);
CREATE INDEX IF NOT EXISTS canal_survey_point_section_idx ON farm.canal_survey_point (section_id, surveyed_on);

CREATE TABLE IF NOT EXISTS farm.canal_balance (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id                 UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  section_id              UUID NOT NULL REFERENCES farm.canal_section(id) ON DELETE CASCADE,
  from_day                DATE NOT NULL,
  to_day                  DATE NOT NULL,
  inflow_af               DOUBLE PRECISION NOT NULL CHECK (inflow_af BETWEEN 0 AND 1e7),
  outflow_af              DOUBLE PRECISION NOT NULL CHECK (outflow_af BETWEEN 0 AND 1e7),
  taken_out_af            DOUBLE PRECISION NULL CHECK (taken_out_af IS NULL OR taken_out_af BETWEEN 0 AND 1e7),   -- NULL: not recorded
  in_accuracy_pct         DOUBLE PRECISION NULL CHECK (in_accuracy_pct IS NULL OR (in_accuracy_pct > 0 AND in_accuracy_pct <= 100)),
  out_accuracy_pct        DOUBLE PRECISION NULL CHECK (out_accuracy_pct IS NULL OR (out_accuracy_pct > 0 AND out_accuracy_pct <= 100)),
  taken_out_accuracy_pct  DOUBLE PRECISION NULL CHECK (taken_out_accuracy_pct IS NULL OR (taken_out_accuracy_pct > 0 AND taken_out_accuracy_pct <= 100)),
  in_structure_id         UUID NULL REFERENCES farm.canal_structure(id) ON DELETE SET NULL,
  out_structure_id        UUID NULL REFERENCES farm.canal_structure(id) ON DELETE SET NULL,
  note                    TEXT NULL CHECK (note IS NULL OR char_length(note) <= 500),
  origin                  TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  entered_by              UUID NULL,
  entered_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (to_day >= from_day AND to_day <= from_day + 366),
  UNIQUE (tenant_id, section_id, from_day, to_day)
);
CREATE INDEX IF NOT EXISTS canal_balance_farm_idx ON farm.canal_balance (tenant_id, farm_id);

CREATE TABLE IF NOT EXISTS farm.canal_survey_plan (
  section_id  UUID PRIMARY KEY REFERENCES farm.canal_section(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  due_day     DATE NULL,
  planned_by  UUID NULL,
  planned_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS canal_survey_plan_farm_idx ON farm.canal_survey_plan (tenant_id, farm_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['canal_section', 'canal_structure', 'canal_survey_point', 'canal_balance', 'canal_survey_plan'] LOOP
    EXECUTE format('ALTER TABLE farm.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_iso ON farm.%I', t);
    EXECUTE format($p$CREATE POLICY tenant_iso ON farm.%I
      USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
      WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid)$p$, t);
  END LOOP;
END $$;

UPDATE platform.capability SET built = true,
  summary = 'Your canal and ditch sections in the order we suggest surveying them, from your survey elevations, your water balances and, where your plan has it, ground movement our science team has checked. Needs checking before use.',
  limits_text = 'Needs checking before use: the order has not been checked against surveys on real canals. It suggests where to survey first and never says a section''s slope has changed or where water went. Ground movement counts only from two or more checked figures, never one, and is for the whole zone a section runs through, along the satellite''s line of sight; today the science export carries no ground-movement figures. Survey elevations and water balances are your own records and count only with their stated accuracy. With nothing that can be judged, a section is not placed. Every mark is a provisional starting point. Needs the farm''s data agreement for the records and the order.'
 WHERE id = 'canal-watch' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('canal-watch', 'tests', 'Canal and grade watch unit and API tests on made-up records, 2026-12-29. Needs checking before use.') ON CONFLICT DO NOTHING;
