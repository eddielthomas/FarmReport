-- =============================================================================
-- 688_feat_scan-hyperspectral.sql: the leaf and soil chemistry screen is built, waiting
-- for the gateway.
-- -----------------------------------------------------------------------------
-- No table of its own: the scan engine stores its readings in farm.observation, with
-- props.scan = 'scan.hyperspectral'. Their numbers never leave the server: the screen
-- shows a hint and the lab test that would confirm it. The data shape is a DRAFT to be
-- confirmed with the gateway owner. Never sets state. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, hints that leaf nitrogen or soil minerals (clay, lime, iron oxides) may be higher or lower than on the rest of your farm, as a prompt to send a sample to a lab.',
  limits_text = 'Waits for the AlphaGeo gateway: until it serves this scan, every farm shows "not available yet" and nothing is measured or charged. The data shape is a draft not yet confirmed with the gateway owner. A prompt to test, never a soil or tissue result: it gives no amount, only how a zone compares with the rest of the farm, and always says to confirm with a lab test. Hints our science team has not yet qualified are shown as "Not yet qualified" with nothing else. Bare soil, residue, moisture and the crop change what the satellite sees. Report.Farm processes no images itself.'
 WHERE id = 'scan.hyperspectral' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.hyperspectral', 'tests', 'Leaf and soil chemistry screen: contract, adapter and API tests on a stand-in gateway answer, 2026-12-29. No real gateway answer seen yet.') ON CONFLICT DO NOTHING;
