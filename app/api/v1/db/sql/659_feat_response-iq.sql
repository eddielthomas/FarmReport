-- =============================================================================
-- 659_feat_response-iq.sql: ResponseIQ, whether soil probes rose after irrigation (RF2).
-- -----------------------------------------------------------------------------
-- No tables of its own: it reads farm.irrigation_window and farm.irrigation_window_probe
-- (657, farm-instruments). Marks the catalogue row built. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each watering, whether your soil probes rose at each depth, shown beside dry periods with no watering.',
  limits_text = 'Needs the farm''s data agreement, a water meter and soil probes brought in with Farm instruments. Uses the RF2 kit''s rules: two of three probes at a depth rising by 0.3 percentage points, and the before-and-after difference. These are provisional settings. A depth that did not respond does not show that water was lost, and the view does not say why.'
 WHERE id = 'response-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('response-iq', 'tests', 'ResponseIQ unit and integration tests, 2026-12-23.') ON CONFLICT DO NOTHING;
