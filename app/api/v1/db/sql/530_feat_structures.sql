-- =============================================================================
-- 530_feat_structures.sql: buildings and ponds already on public maps, per farm.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- Code: api/v1/farm/features/structures/. Notes: docs/features/structures.md
-- =============================================================================

-- What the maps hold inside one farm's outline. A failed look keeps what was there.
CREATE TABLE IF NOT EXISTS farm.farm_structures (
  farm_id       UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  shape         TEXT NOT NULL,           -- fingerprint of the outline these facts are about
  buildings     JSONB NULL,              -- { data, at } | { none, at } | { failed: true }; data from summarizeBuildings() in rules.mjs
  ponds         JSONB NULL,              -- the same, data from summarizePonds()
  us_share      DOUBLE PRECISION NULL,   -- how much of the outline lies in US counties (NOAA), 0 to 1; NULL not checked yet
  next_try_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  working_since TIMESTAMPTZ NULL,        -- someone is looking it up; others wait ten minutes
  started_at    TIMESTAMPTZ NULL,        -- the last lookup began; the next waits at least five minutes
  error         TEXT NULL                -- for staff: what failed last time, never shown to customers
);
-- For a database that made the table before these two columns existed.
ALTER TABLE farm.farm_structures ADD COLUMN IF NOT EXISTS us_share DOUBLE PRECISION NULL;
ALTER TABLE farm.farm_structures ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS farm_structures_tenant_idx ON farm.farm_structures (tenant_id);
CREATE INDEX IF NOT EXISTS farm_structures_due_idx ON farm.farm_structures (next_try_at);

ALTER TABLE farm.farm_structures ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.farm_structures;
CREATE POLICY tenant_iso ON farm.farm_structures
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The name is changed too: the seed's "Buildings and field outlines" promised field outlines,
-- which this does not give. Re-run safe: once renamed, or once marked built by someone else, it
-- matches nothing; a version of this file that ran before the rename is put right.
UPDATE platform.capability SET built = true,
  name = 'Buildings and ponds',
  summary = 'Lists the buildings and ponds that public US maps already show inside each farm, with their sizes and where each list comes from.',
  limits_text = 'United States farms only: a farm is first checked against NOAA''s map of US counties, and one mostly outside them is told so. Buildings come from FEMA''s USA Structures map, which holds only buildings larger than 450 sq ft and is drawn from aerial and satellite images that can be a year or more old; it gives each building''s footprint size and a broad use, which can be wrong. Ponds come from the USGS water body map, which counts reservoirs as lakes and leaves out rivers, canals and marshes. A building counts when its middle lies inside the farm''s outline; for a pond only the part inside counts. Does not find field edges, hoop houses or high tunnels, and draws nothing from images itself. Farms over 20,000 acres, or spread more than about 20 miles across, are not looked up.'
 WHERE id = 'scan.structures' AND (NOT built OR name = 'Buildings and field outlines');
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.structures', 'tests', 'Structures rule and API tests against stand-in map services, 2026-12-20.') ON CONFLICT DO NOTHING;
