-- =============================================================================
-- 685_feat_scan-radar.sql: the two radar scans are built, and wait for the gateway.
-- -----------------------------------------------------------------------------
-- scan.radar (flood and crop-loss) and scan.lband (soil moisture) read radar signals the
-- AlphaGeo gateway has measured, through the relay (scans/gateway-radar.mjs), against a
-- DRAFT data shape (docs/features/scan-radar.md, docs/features/scan-lband.md). The gateway
-- does not serve them yet, so until it does they start nothing.
-- No table of its own: readings go to farm.observation like every scan.
-- Marks the catalogue rows (341) built with honest wording. Never sets state: switching on
-- is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Standing water and sudden change in each zone, seen by radar through cloud, each reading with its uncertainty. Waits for our radar service, which is not connected yet.',
  limits_text = 'Not available yet: the readings come from our radar service, which is not connected, and the data shape is still a draft to be confirmed. Readings our science team has not yet qualified are shown only with a "Not yet qualified" label. Shows a share of each zone, not a map of exactly where the water is. Radar can mistake smooth wet soil, flattened crops or wind on water for change. It shows change, never its cause or any loss in money or yield. Report.Farm processes no radar images itself.'
 WHERE id = 'scan.radar' AND NOT built;

UPDATE platform.capability SET built = true,
  summary = 'Soil moisture for each large zone from long-wave radar, with its uncertainty. Waits for our radar service, which is not connected yet.',
  limits_text = 'Not available yet: the readings come from our radar service, which is not connected, and the data shape is still a draft to be confirmed. Shown only for zones of at least one 100 m by 100 m square (about 2.5 acres), never finer: radar soil moisture from one date is not supported at finer scales. Readings our science team has not yet qualified are shown only with a "Not yet qualified" label. NISAR values from before Dec 29, 2026 are not used (calibration fix). It is not a soil probe, and it does not tell whether a field was irrigated. Report.Farm processes no radar images itself.'
 WHERE id = 'scan.lband' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.radar', 'tests', 'Radar adapter, honesty rule and API tests against a stand-in gateway with made-up readings, 2026-12-29. Not run against the real gateway.'),
('scan.lband', 'tests', 'L-band adapter, scale and calibration rule and API tests against a stand-in gateway with made-up readings, 2026-12-29. Not run against the real gateway.')
ON CONFLICT DO NOTHING;
