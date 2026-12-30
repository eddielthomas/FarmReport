-- =============================================================================
-- 510_feat_report-passport.sql: the field passport is built.
-- -----------------------------------------------------------------------------
-- No tables of its own: a passport is made from what is already stored (readings,
-- alerts, land profile, recorded actions, green-cover reports) and kept in farm.report
-- like every other report. Safe to re-run.
-- This does not switch it on. That is the owner's decision.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'One field''s history in one document: its outline and acres, soil, slope and crop history, greenness season by season, crop alerts and how they closed, the actions recorded and green-cover evidence, oldest first, sealed with a fingerprint.',
  limits_text = 'Only what Report.Farm holds, each fact with its source and date; what we do not hold is listed, not guessed. It has no yields, inputs or ownership. Greenness shows change, not its cause. The words typed for an action are not printed, only its date. The fingerprint lets two copies be compared; it is not a signature and does not prove the facts are true. Soil, slope and crop history cover the United States only.'
 WHERE id = 'report.passport' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.passport', 'tests', 'Field passport tests, 2026-12-19: unit and API tests passing.') ON CONFLICT DO NOTHING;
