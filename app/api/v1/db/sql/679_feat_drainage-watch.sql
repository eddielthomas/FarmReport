-- =============================================================================
-- 679_feat_drainage-watch.sql: Drainage watch (RF2 board, combination 8).
-- -----------------------------------------------------------------------------
-- No tables: it reads the probe and rain records and waterings of farm-instruments (657),
-- the stored land profile (346) and crop health, and stores nothing. Built, not switched
-- on: that is the owner's decision on the control page. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Zones where your soil probes stay wet longer after rain or watering than probes in zones on the same or similar soil, ranked for a visit, with the evidence behind each.',
  limits_text = 'Needs the farm''s data agreement, soil probe records in at least three zones on the same or similar soil, and the soil and land profile to find that soil. It compares how long the soil takes to dry half-way back after each rain of 0.25 in or more on your own gauge, or each watering, and asks for at least three comparisons before it says anything. All settings are provisional and have not been checked on a farm. It does not say why soil stays wet: it never decides that tile lines, ditches or compaction are at fault, and it takes no action. A slower zone can also come from where the probes sit, more water reaching it, or the crop. Check in person before changing anything.'
 WHERE id = 'drainage-watch' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('drainage-watch', 'tests', 'Drainage watch unit and integration tests against made-up records, 2026-12-29.')
ON CONFLICT DO NOTHING;
