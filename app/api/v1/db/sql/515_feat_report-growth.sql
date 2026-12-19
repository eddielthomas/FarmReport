-- =============================================================================
-- 515_feat_report-growth.sql: the season growth curve report is built.
-- -----------------------------------------------------------------------------
-- No tables of its own: the report is made from the stored greenness readings (and crop
-- history, when the customer has it) and kept in farm.report like every other report.
-- Safe to re-run. This does not switch it on. That is the owner's decision.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, whether this season''s greenness is above, within or below the range of the same zone''s own earlier seasons on the same date, and by how much.',
  limits_text = 'Compares each field only with its own past, which may itself have had good or bad years. Needs at least two earlier seasons with enough clear satellite passes near the same date; until then it says there is not enough history yet. History starts when a field is first watched, so a new field shows "not enough history yet" until it has been watched through two earlier seasons. A different crop in an earlier year makes that season a weaker comparison; such seasons are named once this year''s crop is on the USDA crop map (US only), which comes out early the next year. It shows how greenness compares, never why.'
 WHERE id = 'report.growth' AND NOT built;

-- An earlier version of this file shipped shorter limits wording. Bring that wording up to
-- date (only that exact wording, so anything the owner has edited since is left alone).
UPDATE platform.capability SET
  limits_text = 'Compares each field only with its own past, which may itself have had good or bad years. Needs at least two earlier seasons with enough clear satellite passes near the same date; until then it says there is not enough history yet. History starts when a field is first watched, so a new field shows "not enough history yet" until it has been watched through two earlier seasons. A different crop in an earlier year makes that season a weaker comparison; such seasons are named once this year''s crop is on the USDA crop map (US only), which comes out early the next year. It shows how greenness compares, never why.'
 WHERE id = 'report.growth' AND limits_text = 'Compares each field only with its own past, which may itself have had good or bad years. Needs at least two earlier seasons with enough clear satellite passes near the same date; until then it says there is not enough history yet. A different crop in an earlier year makes that season a weaker comparison, and such seasons are named when the crop is known. It shows how greenness compares, never why.';

-- The tests passed on 2026-12-19:
--   node --test tests/unit/report-growth.test.mjs
--   node scripts/dev/test.mjs --features report-growth tests/integration/report-growth.test.mjs
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.growth', 'tests', 'Season growth curve tests, 2026-12-19: unit and integration, all passing.') ON CONFLICT DO NOTHING;
