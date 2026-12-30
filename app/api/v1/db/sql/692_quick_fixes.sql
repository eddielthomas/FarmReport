-- =============================================================================
-- 692_quick_fixes.sql: owner's approved fixes of 2026-12-29 on the catalogue.
-- -----------------------------------------------------------------------------
--   1. The Free trial's draft plan gets change-alerts. action-cards (in the trial) depends
--      on it; its own chain zone-rules -> crop-health -> scan.optical is already in the
--      trial (341 seed). The whole chain is added from depends_on, so anything still missing
--      from it would be added too.
--   2. 'Regional intelligence' is called 'Regional trends' for customers, as the screens
--      already say. The capability id stays 'regional-intel'.
-- Only draft plans change: approved versions never do. Nothing is switched on, no plan is
-- approved and no price changes. Safe to re-run.
-- =============================================================================

-- 1. Free trial: change alerts and everything it needs ---------------------------
WITH RECURSIVE need(id) AS (
  SELECT 'change-alerts'::text WHERE EXISTS (SELECT 1 FROM platform.capability WHERE id = 'change-alerts')
  UNION
  SELECT d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d
)
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, n.id FROM platform.plan_version p, need n
 WHERE p.plan_key = 'trial' AND p.status = 'draft'
   AND EXISTS (SELECT 1 FROM platform.capability WHERE id = n.id)
ON CONFLICT DO NOTHING;

-- 2. Regional trends -------------------------------------------------------------
UPDATE platform.capability SET name = 'Regional trends', updated_at = now()
 WHERE id = 'regional-intel' AND name = 'Regional intelligence';
