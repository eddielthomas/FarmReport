-- =============================================================================
-- 673_feat_structures__fema-buildings.sql: our own copy of FEMA's USA Structures.
-- -----------------------------------------------------------------------------
-- Owner decision 2026-12-28: stop asking Esri's ArcGIS Online for buildings, load FEMA's
-- own state downloads into our database and refresh them once a year. The table starts
-- empty; scripts/data/load-fema-structures.mjs fills it one state at a time. Until a
-- state is loaded, farms there show buildings as "not read" (structures/sources.mjs).
-- Switches nothing on. Additive and safe to re-run.
-- Notes: docs/features/structures.md
--
-- Reference data, the same for every customer and holding nothing about any customer:
-- schema platform, no tenant column. Customer requests (farm_app) may read it, never
-- write it. One partition per state, so a new edition is loaded beside the old one and
-- swapped in at once (ATTACH/DETACH in one transaction): a reader sees the old state or
-- the new one, never half of each.
-- =============================================================================

-- Only the fields buildings(box) uses. FEMA's files also carry addresses, heights and
-- other details; the loader leaves them out.
CREATE TABLE IF NOT EXISTS platform.fema_structure (
  state      CHAR(2) NOT NULL,                          -- USPS code of the state file it came from
  edition    DATE NOT NULL,                             -- the file's edition, e.g. 2026-09-13
  occ_cls    TEXT NULL,                                 -- FEMA OCC_CLS: broad use (Agriculture, Residential, ...)
  prim_occ   TEXT NULL,                                 -- FEMA PRIM_OCC: main use
  sqfeet     DOUBLE PRECISION NULL,                     -- FEMA SQFEET: footprint area, FEMA's own figure
  image_date DATE NULL,                                 -- FEMA IMAGE_DATE: when the source image was taken
  latitude   DOUBLE PRECISION NULL,                     -- FEMA LATITUDE / LONGITUDE: the building's middle
  longitude  DOUBLE PRECISION NULL,
  geom       geometry(MultiPolygon, 4326) NOT NULL,     -- the footprint
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
) PARTITION BY LIST (state);
CREATE INDEX IF NOT EXISTS fema_structure_geom_idx ON platform.fema_structure USING gist (geom);

-- What is loaded, one row per state. A state with no row here has no buildings in the
-- table, and a farm there is told its buildings are not read yet.
CREATE TABLE IF NOT EXISTS platform.fema_structure_edition (
  state      CHAR(2) PRIMARY KEY CHECK (state ~ '^[A-Z]{2}$'),
  edition    DATE NOT NULL,
  file_name  TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),   -- e.g. IA_Structures_20260913.zip
  source_url TEXT NULL,                                                   -- where it was downloaded from, when the loader did it
  rows       INTEGER NOT NULL CHECK (rows >= 0),
  skipped    INTEGER NOT NULL DEFAULT 0 CHECK (skipped >= 0),            -- features without a usable footprint
  loaded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT USAGE ON SCHEMA platform TO farm_app;
GRANT SELECT ON platform.fema_structure, platform.fema_structure_edition TO farm_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform.fema_structure, platform.fema_structure_edition FROM farm_app;

-- Which states a farm's outline touches (from NOAA's county map, asked already), kept so
-- the buildings can be read from the right state files without asking again.
ALTER TABLE farm.farm_structures ADD COLUMN IF NOT EXISTS states TEXT[] NULL;

UPDATE platform.capability
   SET limits_text = replace(limits_text, 'Buildings come from FEMA''s USA Structures map, which holds',
         'Buildings come from FEMA''s USA Structures state files, copied into Report.Farm and refreshed once a year; in a state whose file is not loaded yet, buildings are not read. FEMA''s map holds')
 WHERE id = 'scan.structures' AND limits_text LIKE '%Buildings come from FEMA''s USA Structures map, which holds%';
