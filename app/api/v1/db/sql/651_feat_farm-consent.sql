-- =============================================================================
-- 651_feat_farm-consent.sql: the farm's data agreement is built (RF2, 2026-12-23).
-- -----------------------------------------------------------------------------
-- The table farm.farm_consent already exists (650). This file only marks the catalogue
-- row built and words it honestly. Not switched on: that is the owner's decision.
-- The routes are in farm/features/farm-consent/feature.mjs, behind FARM_RF2=1.
-- Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'One agreement per farm that lets Report.Farm use the farm''s own instrument records: to measure the farm, keep the results, test its methods with names removed, and add to regional totals. An owner gives it and can withdraw it at any time.',
  limits_text = 'Covers the farm''s own records only, such as meter and probe readings; public satellite pictures do not need it. Only an account owner can agree; staff cannot agree for a farm. Withdrawing stops new use at once, but cannot pull records back out of regional totals or tested models already made. The wording is a draft until the owner has reviewed it.'
 WHERE id = 'farm-consent' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('farm-consent', 'tests', 'farm-consent tests, 2026-12-23: unit 11 of 11, API 16 of 16 (with FARM_RF2=1), including running this file twice.')
ON CONFLICT DO NOTHING;
