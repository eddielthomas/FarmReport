-- =============================================================================
-- 663_feat_thermal-iq.sql: ThermalIQ is built (RF2 package D).
-- -----------------------------------------------------------------------------
-- No table of its own: it reads farm.science_estimate (662), kind 'thermal_contrast_k'.
-- Marks the catalogue row (650) built with honest wording. Never sets state: switching on
-- is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, how much warmer or cooler it read than matched neighbours on the same satellite pass, when our science team has checked the figure, with a provisional mark for zones worth a walk.',
  limits_text = 'Shows only figures our science team has marked as checked, each with its uncertainty; every other zone says why nothing is shown. Today no zone has a checked figure: the current science export holds no validated satellite heat measurement at zone scale, so every zone shows as not yet checked. Needs the farm''s data agreement. The +2 K (3.6 °F) review mark is a provisional starting point, not a tested threshold. A warmer zone is a reason to look, not a diagnosis: it does not show a leak, crop stress, yield or any loss. Report.Farm processes no images itself.'
 WHERE id = 'thermal-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('thermal-iq', 'tests', 'ThermalIQ rule and API tests on made-up estimates, 2026-12-23.') ON CONFLICT DO NOTHING;
