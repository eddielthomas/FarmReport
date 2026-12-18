-- =============================================================================
-- 460_feat_report-change.sql: the vegetation change report is built.
-- -----------------------------------------------------------------------------
-- No tables of its own: the report is made from the stored greenness readings and
-- kept in farm.report like every other report. Safe to re-run.
-- This does not switch it on. That is the owner's decision.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'What changed in each zone since about a week and about a month ago, with the biggest change first.',
  limits_text = 'It shows that greenness changed, never why. Each change says whether two clear satellite passes agree or only one shows it so far. Zones with no clear pass are named, not guessed.'
 WHERE id = 'report.change' AND NOT built;

-- The tests passed on 2026-12-18, after the review fixes: 35 unit tests and 18 through the API.
--   node --test tests/unit/report-change.test.mjs
--   node scripts/dev/test.mjs --features report-change tests/integration/report-change.test.mjs
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.change', 'tests', 'Vegetation change report tests, 2026-12-18: 35 unit, 18 integration, all passing.') ON CONFLICT DO NOTHING;
