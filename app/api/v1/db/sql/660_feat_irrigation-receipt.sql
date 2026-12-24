-- =============================================================================
-- 660_feat_irrigation-receipt.sql: the irrigation receipt, one per watering (RF2).
-- -----------------------------------------------------------------------------
-- No tables of its own: it reads the windows of 657 and, when package D's table exists,
-- qualified estimates from farm.science_estimate (662). Marks the catalogue row built.
-- Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each watering: what the meter delivered, whether rain fell around it, whether the shallow and deep probes rose, and what to check next.',
  limits_text = 'Needs the farm''s data agreement and records brought in with Farm instruments. Heat and soil-electrical numbers appear only once the AGEO experimenter has qualified them. Water loss is always shown as undetermined: the receipt never says water was wasted, lost or saved. The probe rules are provisional settings.'
 WHERE id = 'irrigation-receipt' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('irrigation-receipt', 'tests', 'Irrigation receipt unit and integration tests, 2026-12-23.') ON CONFLICT DO NOTHING;
