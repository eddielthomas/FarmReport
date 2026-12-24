-- =============================================================================
-- 664_feat_electrical-iq.sql: ElectricalIQ is built (RF2 package D).
-- -----------------------------------------------------------------------------
-- No table of its own: it reads farm.science_estimate (662), kind 'moisture_theta'.
-- Marks the catalogue row (650) built with honest wording. Never sets state: switching on
-- is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, the soil moisture our science team estimated from calibrated electrical soil readings, when they have checked it, in inches of water per foot of soil.',
  limits_text = 'Shows only estimates our science team has marked as checked, each with its uncertainty; every other zone says why nothing is shown. Today no zone has a checked estimate: the current science export holds no moisture figures. An estimate holds only inside the range its calibration was made over, and the current export does not yet say what that range is. It is not a probe reading and sets no review mark. Needs the farm''s data agreement. Report.Farm fits no model itself.'
 WHERE id = 'electrical-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('electrical-iq', 'tests', 'ElectricalIQ rule and API tests on made-up estimates, 2026-12-23.') ON CONFLICT DO NOTHING;
