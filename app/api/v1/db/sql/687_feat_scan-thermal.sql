-- =============================================================================
-- 687_feat_scan-thermal.sql: the water-use and heat scan is built, waiting for the gateway.
-- -----------------------------------------------------------------------------
-- No table of its own: the scan engine stores its readings in farm.observation, with
-- props.scan = 'scan.thermal' (scans/gateway-adapters.mjs, features/_sat/contract.mjs).
-- The data shape is a DRAFT to be confirmed with the gateway owner. Marks the catalogue
-- row (341) built with honest wording. Never sets state: switching on is the owner's
-- decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, how much water the crop used on the day of each satellite heat pass, how far it fell short of what it could have used, and how much warmer it read than matched land, when our science team has checked the figure.',
  limits_text = 'Waits for the AlphaGeo gateway: until it serves this scan, every farm shows "not available yet" and nothing is measured or charged. The data shape is a draft not yet confirmed with the gateway owner. Figures our science team has not yet qualified are shown as "Not yet qualified" with no number. Each figure carries its own uncertainty, sensor and date; zones too small for the sensor''s pixels get no figure. Water use is what the crop gave off, not what it needs, and this scan never starts, stops or changes watering. A warmer zone is a reason to look, not a diagnosis. The +2 K (3.6 °F) review mark is a provisional starting point, not a tested threshold. Report.Farm processes no images itself.'
 WHERE id = 'scan.thermal' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.thermal', 'tests', 'Water-use and heat scan: contract, adapter and API tests on a stand-in gateway answer, 2026-12-29. No real gateway answer seen yet.') ON CONFLICT DO NOTHING;
