-- =============================================================================
-- 500_feat_report-season.sql: the season review is built.
-- -----------------------------------------------------------------------------
-- No tables of its own: the report is made from the stored greenness readings, the
-- farm's alerts and, where it exists, the season-weather feature's stored days, and is
-- kept in farm.report like every other report. Safe to re-run.
-- This does not switch it on. That is the owner's decision.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'How the season went in each zone: the peak in greenness and its date, when it rose and fell, sharp drops and how long they lasted, how often the satellite saw it, and the alerts raised.',
  limits_text = 'A review of greenness from satellite passes, not a yield estimate, and it never says why greenness changed. Rise and fall dates are only as close as the clear passes around them. Rain and growing degree days are added only where the season weather panel has them, for the area around the farm, not the field.'
 WHERE id = 'report.season' AND NOT built;

-- The tests passed on 2026-12-19:
--   node --test tests/unit/report-season.test.mjs
--   node scripts/dev/test.mjs --features report-season tests/integration/report-season.test.mjs
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.season', 'tests', 'Season review tests, 2026-12-19: unit and integration, all passing.') ON CONFLICT DO NOTHING;
