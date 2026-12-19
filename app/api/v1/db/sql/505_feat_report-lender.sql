-- =============================================================================
-- 505_feat_report-lender.sql: the lender field report is built.
-- -----------------------------------------------------------------------------
-- No tables of its own: the report is made from stored readings, land profiles and
-- alerts, and kept in farm.report like every other report. Safe to re-run.
-- This does not switch it on. That is the owner's decision.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Evidence about one field for a lender: where it is, its soil, slope and crop history, this season''s greenness against earlier seasons, and its alerts, as of the moment it is made, sealed with a fingerprint that shows the shared report has not changed since.',
  limits_text = 'Not a valuation, a yield or income estimate, a credit opinion or an inspection. Built only from public US maps, satellite greenness and the account''s own alerts; what is missing is said. County and state are not given. The fingerprint alone does not prove a printed copy unchanged: a copy is checked against the shared link.'
 WHERE id = 'report.lender' AND NOT built;

-- The tests passed on 2026-12-19:
--   node --test tests/unit/report-lender.test.mjs
--   node scripts/dev/test.mjs --features report-lender tests/integration/report-lender.test.mjs
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.lender', 'tests', 'Lender field report tests, 2026-12-19: unit and integration, all passing.') ON CONFLICT DO NOTHING;
