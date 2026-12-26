-- =============================================================================
-- 640_demo_portfolio.sql: where demo accounts and public reference farms are marked.
-- -----------------------------------------------------------------------------
-- Tables only, no rows. Rows are written by scripts/demo/load-portfolio.mjs, which runs
-- only with DEMO_PORTFOLIO=1 on a development machine (docs/core/demo-portfolio.md).
--   platform.demo_account          an account made for the sales demonstration, one per
--                                  plan scenario. Every row it owns goes with --remove.
--   farm.public_reference          a farm that is a real, public property and not a
--                                  customer: its sources, licences and confidence. The
--                                  farm page, reports and shared links show a banner for it.
--   farm.public_reference_zone     each zone's kind, crop, source and confidence
--   farm.public_reference_version  every geometry the farm has had, numbered
-- Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.demo_account (
  tenant_id  UUID PRIMARY KEY REFERENCES iam.tenant(id) ON DELETE CASCADE,
  scenario   TEXT NOT NULL UNIQUE CHECK (scenario IN ('trial','basic','pro_160','pro_640','pro_2000','business','buyer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS farm.public_reference (
  farm_id            UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id          UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  property_id        TEXT NOT NULL UNIQUE CHECK (property_id ~ '^RF-[0-9]{2,3}$'),
  label              TEXT NOT NULL,
  country            TEXT NULL,
  region             TEXT NULL,
  published_acres    NUMERIC NULL,
  published_source   TEXT NULL,
  mapped_acres       NUMERIC NULL,
  zone_acres         NUMERIC NULL,
  acreage_note       TEXT NULL,
  outline_confidence TEXT NOT NULL CHECK (outline_confidence IN ('verified','estimated')),
  outline_sources    JSONB NOT NULL DEFAULT '[]'::jsonb,   -- per parcel: source, url, licence, confidence, why, retrieved
  missing            JSONB NOT NULL DEFAULT '[]'::jsonb,
  sources_tried      JSONB NOT NULL DEFAULT '[]'::jsonb,
  manifest_hash      TEXT NOT NULL,
  geometry_hash      TEXT NOT NULL,
  geometry_version   INTEGER NOT NULL DEFAULT 1,
  loaded_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS public_reference_tenant_idx ON farm.public_reference (tenant_id);

CREATE TABLE IF NOT EXISTS farm.public_reference_zone (
  zone_id    UUID PRIMARY KEY REFERENCES farm.zone(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('production','pasture','woodland','vineyard','orchard','buildings','water','roads','other')),
  crop       TEXT NULL,
  source     TEXT NOT NULL,
  source_url TEXT NULL,
  licence    TEXT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('verified','estimated')),
  why        TEXT NULL
);
CREATE INDEX IF NOT EXISTS public_reference_zone_farm_idx ON farm.public_reference_zone (tenant_id, farm_id);

CREATE TABLE IF NOT EXISTS farm.public_reference_version (
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL CHECK (version >= 1),
  geometry      JSONB NOT NULL,   -- the parcels and zones as the file drew them
  manifest_hash TEXT NOT NULL,
  loaded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (farm_id, version)
);
CREATE INDEX IF NOT EXISTS public_reference_version_tenant_idx ON farm.public_reference_version (tenant_id, farm_id);

ALTER TABLE farm.public_reference ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.public_reference;
CREATE POLICY tenant_iso ON farm.public_reference
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.public_reference_zone ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.public_reference_zone;
CREATE POLICY tenant_iso ON farm.public_reference_zone
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.public_reference_version ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.public_reference_version;
CREATE POLICY tenant_iso ON farm.public_reference_version
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- Customer connections only read these; the loader writes them as the database owner.
REVOKE INSERT, UPDATE, DELETE ON farm.public_reference, farm.public_reference_zone, farm.public_reference_version FROM farm_app;
GRANT SELECT ON farm.public_reference, farm.public_reference_zone, farm.public_reference_version TO farm_app;
