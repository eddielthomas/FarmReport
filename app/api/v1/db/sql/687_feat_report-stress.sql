-- =============================================================================
-- 687_feat_report-stress.sql: the heat and crop stress report is built, waiting for the gateway.
-- -----------------------------------------------------------------------------
-- No table of its own: a report kind ('stress') built from scan.thermal's stored readings
-- (features/report-stress). Marks the catalogue row (341) built with honest wording.
-- Never sets state: switching on is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Which zones were at or past a provisional heat or water-shortfall mark in the period, from the water-use and heat scan, with what else could explain it and what to check.',
  limits_text = 'Waits for the AlphaGeo gateway: until the water-use and heat scan has readings, every report is empty and nothing is charged. Counts only figures our science team has qualified; the rest are listed as not yet qualified with no number. The marks (+2 K or 3.6 °F warmer than matched land, or a water shortfall of 50 out of 100) are provisional starting points, not tested thresholds. It does not say why a zone is stressed, and it never starts, stops or changes watering or says how much to water.'
 WHERE id = 'report.stress' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.stress', 'tests', 'Heat and crop stress report: rule and API tests on stand-in readings, 2026-12-29. No real gateway answer seen yet.') ON CONFLICT DO NOTHING;
