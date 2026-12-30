-- =============================================================================
-- 686_feat_scan-radar__reports.sql: the flood and all-weather reports are built.
-- -----------------------------------------------------------------------------
-- Both are made from stored radar readings (685, features/scan-radar). They wait for the
-- radar scan, which waits for the gateway. Marks the catalogue rows (341) built with
-- honest wording. Never sets state. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Which zones were under water on each radar pass in a period, as a share and in acres, with the uncertainty of each reading. Waits for our radar service, which is not connected yet.',
  limits_text = 'Not available yet: it needs radar readings, which come from our radar service, which is not connected. Readings not yet qualified by our science team are listed with a "Not yet qualified" label and never counted in the summary. Water is given as a share of each zone, not a map of exactly where it lies. The 5% mark for calling a zone wet is a starting point, not a tested threshold. It says nothing about damage, cause or insurance.'
 WHERE id = 'report.flood' AND NOT built;

UPDATE platform.capability SET built = true,
  summary = 'What radar saw change in each zone while cloud hid it from the crop-health satellite, gap by gap. Waits for our radar service, which is not connected yet.',
  limits_text = 'Not available yet: it needs radar readings, which come from our radar service, which is not connected. Gaps come from the crop-health readings you already have; without them the whole period is treated as one gap and the report says so. A radar change can be harvest, tillage, flattened crops, water or wet soil: it shows that something changed, never why. Readings not yet qualified are listed with a "Not yet qualified" label and never counted in the summary. The 1.5 dB change mark and the 10-day gap are starting points, not tested thresholds.'
 WHERE id = 'report.allweather' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.flood', 'tests', 'Flood report rule and API tests on made-up radar readings, 2026-12-29.'),
('report.allweather', 'tests', 'All-weather change report rule and API tests on made-up radar and greenness readings, 2026-12-29.')
ON CONFLICT DO NOTHING;
