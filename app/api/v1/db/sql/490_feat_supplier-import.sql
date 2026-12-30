-- =============================================================================
-- 490_feat_supplier-import.sql: adding many suppliers and farms from one file.
-- -----------------------------------------------------------------------------
-- No table: a file is checked and saved in one go and nothing about it is kept
-- (farm/features/supplier-import). Who imported, and how much, goes to the audit
-- trail like every other change.
--
-- One function. It reads an outline and answers NULL for anything that is not a
-- valid area in longitude and latitude, instead of raising an error. So one bad
-- outline in a file of 500 is a problem on its own row, not a failure of the file.
--
-- No catalogue row is touched. The import is part of 'buyer-portfolio', which is
-- already built, and it is not switched on here. Safe to re-run.
-- =============================================================================

CREATE OR REPLACE FUNCTION farm.supplier_import_outline(p_geojson TEXT) RETURNS geometry
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  g geometry;
BEGIN
  IF p_geojson IS NULL THEN RETURN NULL; END IF;
  g := ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(p_geojson), 4326));
  -- The same test the single-farm form applies (farm/farms.mjs).
  IF g IS NULL OR GeometryType(g) NOT IN ('POLYGON', 'MULTIPOLYGON') OR NOT ST_IsValid(g) THEN RETURN NULL; END IF;
  -- Outside these the map would quietly bend the numbers into range.
  IF ST_XMin(g) < -180 OR ST_XMax(g) > 180 OR ST_YMin(g) < -90 OR ST_YMax(g) > 90 THEN RETURN NULL; END IF;
  g := ST_Multi(g);
  -- It must be measurable the way a farm's area is measured, and cover some ground.
  IF NOT COALESCE(ST_Area(g::geography) > 0, false) THEN RETURN NULL; END IF;
  RETURN g;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;

COMMENT ON FUNCTION farm.supplier_import_outline(TEXT) IS
  'GeoJSON text to a valid 2D MultiPolygon in longitude and latitude, or NULL. Never raises. Used by the supplier import.';
