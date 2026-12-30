-- =============================================================================
-- 677_feat_water-arrival.sql: the water arrival clock (RF2 combination 5).
-- -----------------------------------------------------------------------------
-- No tables of its own: it reads farm.irrigation_window, farm.irrigation_window_probe and
-- farm.instrument_reading (657, farm-instruments). Its notices are farm alerts of kind
-- 'water-late' (203). Marks the catalogue row built; its state is left as it is.
-- Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each block and probe, how long water usually takes to reach it after the meter starts, and whether each watering was on time, early or later than usual.',
  limits_text = 'Needs the farm''s data agreement, a water meter, a rain gauge and soil probes brought in with Farm instruments. Learns only from rain-free waterings with a timed meter start and probe readings with no gap over two hours. A probe needs eight such arrivals before it gets a usual time: the middle of its past arrivals, plus or minus three robust spreads. These are provisional settings. It does not allow for how much water was given. A late or missing rise is a reason to check, not a diagnosis, and the view does not say why. Late waterings of the last 14 days raise a farm alert, emailed like other alerts.'
 WHERE id = 'water-arrival' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('water-arrival', 'tests', 'Water arrival clock unit and integration tests, 2026-12-29.') ON CONFLICT DO NOTHING;
