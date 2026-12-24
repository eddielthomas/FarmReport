-- =============================================================================
-- 652_feat_field-watch.sql: FieldWatch is built (RF2, package A, 2026-12-23).
-- -----------------------------------------------------------------------------
-- No table: FieldWatch stores nothing. It reads the greenness readings crop health
-- already keeps (farm.observation, measurement 'ndvi') through the kit, and the crop
-- stage the grower chose in irrigation planning when there is one.
-- Marks the catalogue row (650) built with honest words. Never sets state: switching
-- on is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For every zone, the newest clear greenness reading and the readings before it, with the dates and the gaps between them.',
  limits_text = 'Shows satellite greenness (NDVI) readings only, as far back as your plan shows. Passes are irregular: clouds and haze leave gaps, and readings that may be hazy are set aside until the next clear pass. Greenness does not say why a crop looks the way it does. The crop stage is shown only where you have set one. The gap and age settings are provisional.'
 WHERE id = 'field-watch' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('field-watch', 'tests', 'FieldWatch unit and API tests, 2026-12-23.') ON CONFLICT DO NOTHING;
