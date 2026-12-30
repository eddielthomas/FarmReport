-- =============================================================================
-- 661_feat_data-quality-watch.sql: Data quality watch, instrument faults (RF2).
-- -----------------------------------------------------------------------------
-- No tables of its own: it reads the readings of 657 (farm-instruments). It raises no
-- alerts and sends nothing. Marks the catalogue row built. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'A list of instrument faults for whoever looks after them: stuck probes, meters that went backwards, missing or failed readings and clocks that are off.',
  limits_text = 'Needs the farm''s data agreement and records brought in with Farm instruments. Works from the readings alone, with provisional settings, so it shows what the records look like, not what broke. It sends no alerts or emails.'
 WHERE id = 'data-quality-watch' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('data-quality-watch', 'tests', 'Data quality watch unit and integration tests, 2026-12-23.') ON CONFLICT DO NOTHING;
