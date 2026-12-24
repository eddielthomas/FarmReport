-- =============================================================================
-- 657_feat_farm-instruments.sql: a farm's own water meter, soil probe and rain gauge
-- records, and the irrigation windows worked out from them (RF2, package C).
-- -----------------------------------------------------------------------------
--   farm.instrument               one meter, probe or rain gauge on one farm
--   farm.instrument_import        each CSV brought in: who, when, checksum, counts, rejected rows
--   farm.instrument_reading       one reading. value NULL = a failed reading, never 0
--   farm.irrigation_window        one watering ("event") or rain-free comparison ("control")
--   farm.irrigation_window_probe  one probe in one window: its rise and onset
-- Columns other packages read are exactly those of docs/features/rf2-contract.md; the
-- extra ones are this package's own and may be NULL for rows other loaders write.
-- Using the records needs the farm's agreement (farm.farm_consent, 650).
-- Only adds. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.instrument (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id     UUID NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  label       TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 64),
  kind        TEXT NOT NULL CHECK (kind IN ('meter_litres', 'probe_theta', 'rain_mm')),
  -- A meter's readings are either its register (running total) or what it delivered
  -- in the interval ending at the reading. NULL for probes and rain gauges.
  meter_mode  TEXT NULL CHECK (meter_mode IN ('total', 'interval')),
  depth_cm    INT NULL CHECK (depth_cm BETWEEN 1 AND 500),
  origin      TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'meter_litres') = (meter_mode IS NOT NULL)),
  CHECK ((kind = 'probe_theta') = (depth_cm IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS instrument_label_uq ON farm.instrument (tenant_id, farm_id, label);

CREATE TABLE IF NOT EXISTS farm.instrument_import (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id         UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  name            TEXT NULL CHECK (char_length(name) <= 120),
  checksum        TEXT NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),   -- sha256 of the file as sent
  bytes           INT NOT NULL CHECK (bytes >= 0),
  timezone        TEXT NOT NULL,                                     -- the farm's, used for local days
  row_count       INT NOT NULL CHECK (row_count >= 0),
  accepted_count  INT NOT NULL CHECK (accepted_count >= 0),
  failed_count    INT NOT NULL DEFAULT 0 CHECK (failed_count >= 0),  -- kept, with the value left empty
  rejected_count  INT NOT NULL CHECK (rejected_count >= 0),
  rejected        JSONB NOT NULL DEFAULT '[]'::jsonb,                -- [{line, reason}], the first 500
  failed          JSONB NOT NULL DEFAULT '[]'::jsonb,                -- [{line, reason}], the first 500
  created_by      UUID NULL,                                         -- NULL: Report.Farm staff
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_by      UUID NULL,
  removed_at      TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS instrument_import_farm_idx ON farm.instrument_import (tenant_id, farm_id, created_at DESC);
-- The same file brought in twice while the first is still there is the same import.
CREATE UNIQUE INDEX IF NOT EXISTS instrument_import_live_uq ON farm.instrument_import (tenant_id, farm_id, checksum) WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS farm.instrument_reading (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id        UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id        UUID NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  instrument_id  UUID NOT NULL REFERENCES farm.instrument(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('meter_litres', 'probe_theta', 'rain_mm')),
  depth_cm       INT NULL,
  value          DOUBLE PRECISION NULL,          -- NULL = failed reading, never 0
  observed_at    TIMESTAMPTZ NOT NULL,           -- UTC
  local_day      DATE NOT NULL,                  -- the farm's own day
  quality_ok     BOOLEAN NOT NULL,
  origin         TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  source_id      TEXT NULL,
  import_id      UUID NULL REFERENCES farm.instrument_import(id) ON DELETE CASCADE,
  CHECK (value IS NOT NULL OR NOT quality_ok)
);
CREATE UNIQUE INDEX IF NOT EXISTS instrument_reading_uq ON farm.instrument_reading (instrument_id, observed_at);
CREATE INDEX IF NOT EXISTS instrument_reading_farm_idx ON farm.instrument_reading (tenant_id, farm_id, kind, observed_at);
CREATE INDEX IF NOT EXISTS instrument_reading_import_idx ON farm.instrument_reading (import_id);

CREATE TABLE IF NOT EXISTS farm.irrigation_window (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id       UUID NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('event', 'control')),
  starts_at     TIMESTAMPTZ NOT NULL,
  local_day     DATE NOT NULL,
  rain_mm       DOUBLE PRECISION NULL,           -- NULL: no rain record covers the window
  litres        DOUBLE PRECISION NULL,           -- NULL: part of the delivery could not be read
  origin        TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  source_id     TEXT NOT NULL,
  derived_from  TEXT NOT NULL CHECK (derived_from IN ('readings', 'imported')),
  -- This package's own (NULL for imported windows):
  ends_at              TIMESTAMPTZ NULL,         -- the last metered interval of the watering
  start_uncertainty_h  DOUBLE PRECISION NULL,    -- how long the first metered interval was
  overlapped           BOOLEAN NOT NULL DEFAULT false,   -- another watering inside its response period
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS irrigation_window_source_uq ON farm.irrigation_window (tenant_id, farm_id, source_id);
CREATE INDEX IF NOT EXISTS irrigation_window_farm_idx ON farm.irrigation_window (tenant_id, farm_id, starts_at DESC);

CREATE TABLE IF NOT EXISTS farm.irrigation_window_probe (
  window_id      UUID NOT NULL REFERENCES farm.irrigation_window(id) ON DELETE CASCADE,
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  probe_label    TEXT NOT NULL,
  depth_cm       INT NOT NULL,
  rise           DOUBLE PRECISION NULL,          -- volumetric fraction change, peak minus baseline
  onset_h        DOUBLE PRECISION NULL,
  -- This package's own (NULL for imported windows):
  instrument_id  UUID NULL REFERENCES farm.instrument(id) ON DELETE SET NULL,
  post_minus_pre DOUBLE PRECISION NULL,          -- the reading at the end of the response period minus the baseline
  PRIMARY KEY (window_id, probe_label)
);

ALTER TABLE farm.instrument ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.instrument;
CREATE POLICY tenant_iso ON farm.instrument
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.instrument_import ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.instrument_import;
CREATE POLICY tenant_iso ON farm.instrument_import
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.instrument_reading ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.instrument_reading;
CREATE POLICY tenant_iso ON farm.instrument_reading
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.irrigation_window ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.irrigation_window;
CREATE POLICY tenant_iso ON farm.irrigation_window
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.irrigation_window_probe ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.irrigation_window_probe;
CREATE POLICY tenant_iso ON farm.irrigation_window_probe
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Bring in your water meter, soil probe and rain gauge records as a CSV file, and see each import with what was kept and what was turned away.',
  limits_text = 'Needs the farm''s data agreement. One CSV at a time, up to 2 MB and 20,000 rows. Readings that failed stay empty, never zero. Watering and dry comparison periods are worked out with provisional settings and depend on how often your meter and probes read.'
 WHERE id = 'farm-instruments' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('farm-instruments', 'tests', 'Farm instruments unit and integration tests, 2026-12-23.') ON CONFLICT DO NOTHING;
