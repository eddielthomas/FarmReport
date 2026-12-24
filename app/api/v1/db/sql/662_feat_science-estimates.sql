-- =============================================================================
-- 662_feat_science-estimates.sql: the AGEO experimenter's zone estimates (RF2 package D).
-- -----------------------------------------------------------------------------
--   farm.science_import    one row per document brought in: its contract version, the
--                          sha256 digest of the document, its origin, the operator's
--                          label-to-zone mapping and the reason-code dictionary.
--   farm.science_estimate  one row per zone and kind, columns exactly as
--                          docs/features/rf2-contract.md gives them. Missing stays NULL
--                          with the experimenter's reason code; never zero.
-- The experimenter computes and qualifies these numbers; this app stores and shows them
-- (owner, 2026-12-23; decision D1). ThermalIQ (663), ElectricalIQ (664) and GroundIQ
-- (665) read them. No catalogue row: the import is for Report.Farm staff only.
-- Safe to re-run. Only adds.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.science_import (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id          UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  contract         TEXT NOT NULL CHECK (contract = 'zone_science'),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  generated        DATE NOT NULL,
  source_digest    TEXT NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  origin           TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  zone_map         JSONB NOT NULL DEFAULT '{}'::jsonb,    -- document label → farm.zone id
  reason_codes     JSONB NOT NULL DEFAULT '{}'::jsonb,    -- code → the experimenter's words
  zone_count       INT NOT NULL CHECK (zone_count >= 0),
  imported_by      UUID NULL,                             -- NULL: a staff token with no person
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, farm_id, source_digest)
);
CREATE INDEX IF NOT EXISTS science_import_farm_idx ON farm.science_import (tenant_id, farm_id, created_at DESC);

ALTER TABLE farm.science_import ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.science_import;
CREATE POLICY tenant_iso ON farm.science_import
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.science_estimate (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id          UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id          UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('thermal_contrast_k', 'moisture_theta', 'los_mm')),
  value            DOUBLE PRECISION NULL,                 -- NULL = not available, never 0
  uncertainty      DOUBLE PRECISION NULL CHECK (uncertainty IS NULL OR uncertainty > 0),
  null_reason      TEXT NULL CHECK (null_reason IS NULL OR null_reason ~ '^[A-Z0-9_]{1,100}$'),
  observed_at      TIMESTAMPTZ NULL,
  local_day        DATE NULL,
  maturity         TEXT NOT NULL CHECK (maturity IN ('DEVELOPMENT_UNVALIDATED', 'RESEARCH_PREVIEW', 'QUALIFIED')),
  contract_version TEXT NOT NULL,
  source_digest    TEXT NOT NULL,
  origin           TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  CHECK (value IS NULL OR null_reason IS NULL)            -- a reason only for what is missing
);
-- The same document twice adds nothing.
CREATE UNIQUE INDEX IF NOT EXISTS science_estimate_once ON farm.science_estimate (tenant_id, zone_id, kind, source_digest);
CREATE INDEX IF NOT EXISTS science_estimate_farm_idx ON farm.science_estimate (tenant_id, farm_id, kind);

ALTER TABLE farm.science_estimate ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.science_estimate;
CREATE POLICY tenant_iso ON farm.science_estimate
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
