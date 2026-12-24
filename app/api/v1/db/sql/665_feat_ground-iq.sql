-- =============================================================================
-- 665_feat_ground-iq.sql: GroundIQ is built (RF2 package D).
-- -----------------------------------------------------------------------------
-- No table of its own: it reads farm.science_estimate (662), kind 'los_mm'.
-- Marks the catalogue row (650) built with honest wording. Never sets state: switching on
-- is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'For each zone, how far the ground moved along the satellite''s line of sight against a stable reference point, when our science team has checked the figure, with a provisional mark for an exploratory look.',
  limits_text = 'Shows only figures our science team has marked as checked, each with its uncertainty; every other zone says why nothing is shown. Today there are none: the current science export carries no ground-movement figures. Movement is along the satellite''s line of sight, not straight up or down. The three-times-uncertainty review mark is a provisional starting point, not a tested threshold. It is a screening aid, not a safety assessment, and does not say why the ground moved. Needs the farm''s data agreement. Report.Farm processes no radar images itself.'
 WHERE id = 'ground-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('ground-iq', 'tests', 'GroundIQ rule and API tests on made-up estimates, 2026-12-23.') ON CONFLICT DO NOTHING;
