-- =============================================================================
-- 525_feat_water-map.sql: where water is likely to collect, from free US public maps,
-- and the drainage report made from it.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- What the public maps last said about one outline (a zone, or the farm while it has no
-- zones). A failed refresh keeps what was there, marked stale. Shapes: water-map/rules.mjs.
CREATE TABLE IF NOT EXISTS farm.water_map (
  outline_id    UUID PRIMARY KEY,               -- a zone, or the farm itself while it has no zones
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  shape         TEXT NOT NULL,                  -- fingerprint of the outline these facts are about
  flood         JSONB NULL,                     -- FEMA flood zones: { data, at, stale? } | { none, at } | { failed: true }
  soil          JSONB NULL,                     -- wet soils from the USDA soil survey, the same way
  water         JSONB NULL,                     -- USGS streams, drainageways and water bodies, the same way
  next_try_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  working_since TIMESTAMPTZ NULL,               -- set while one server is asking the maps
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS water_map_farm_idx ON farm.water_map (tenant_id, farm_id);
ALTER TABLE farm.water_map ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.water_map;
CREATE POLICY tenant_iso ON farm.water_map
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The catalogue promised "where water collects and how long it stays", needing the radar
-- scan (scan.radar), which is not built. What is built here is the public-map half only, so
-- it depends on scan.land alone and says the narrower thing. The lead's task said to change it.
UPDATE platform.capability SET built = true, depends_on = '{scan.land}',
  summary = 'Where water is likely to collect in each field, from public maps: FEMA flood zones, wet soils from the USDA soil survey, and the streams, drainageways and ponds USGS maps.',
  limits_text = 'From public maps, not seen on your land: it does not show where water is now or how long it stays after rain. FEMA zones are flood insurance maps of river and coastal flooding, and many small streams are not studied. The soil survey describes mapped areas, not single spots, and does not know about tile drains or ditches. Small ditches and tile lines are often missing from the USGS map. Farms in the United States only.'
 WHERE id = 'water-map' AND NOT built;

UPDATE platform.capability SET built = true,
  summary = 'A report of where water is likely to collect in each field, from public maps, with the slope and the rain forecast for the coming week.',
  limits_text = 'From public maps and a forecast, not seen on your land: it does not show where water is now or how long it stays after rain. Slope is included only with the soil and land profile, and the rain forecast only with weather warnings. Farms in the United States only.'
 WHERE id = 'report.drainage' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('water-map', 'tests', 'Water map rule and API tests against stand-in FEMA, USGS and USDA services, 2026-12-20.'),
('report.drainage', 'tests', 'Drainage report rule and API tests against stand-in services, 2026-12-20.')
ON CONFLICT DO NOTHING;
