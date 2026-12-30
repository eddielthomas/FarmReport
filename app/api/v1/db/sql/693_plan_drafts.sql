-- =============================================================================
-- 693_plan_drafts.sql: owner's decisions of 2026-12-29 on the draft plans.
-- -----------------------------------------------------------------------------
--   1. Free trial: a one-off grant of 100 credits instead of 50 (billing/credits.mjs reads
--      plan_version.credits.once).
--   2. Basic keeps the lender field report (1,490 credits) and the field passport (1,990).
--      Its monthly credits (100) do not cover either, so each carries the plan-content note
--      'Needs a credit pack' (platform.plan_capability.note), shown beside it on the plan
--      cards and price list once it is switched on.
--   3. The four paid imagery items that are not built (scan.sharp, sharp-imagery,
--      scan.daily, scan.capture) leave every draft plan. Their catalogue rows stay, so
--      customers still see them as 'Coming soon'.
--   4. Buyer portfolio gets action cards (field visits are part of action cards) and
--      'Did the fix work?' (fix-check). Each is added only when everything it depends on is
--      already in the plan: change-alerts -> zone-rules -> crop-health -> scan.optical, and
--      crop-health -> scan.optical.
--   5. Radar moves from Basic to Pro: scan.radar and report.flood leave Basic. Pro,
--      Business and Buyer keep them. A warning is raised if anything left in Basic needs
--      either of them (tests/integration/plan-drafts-693.test.mjs checks there is none). Not an
--      error: a run with only some features' migrations (FARM_FEATURES_ONLY) can still have
--      older dependencies, such as water-map's before 525 moved it off radar.
-- Only draft plans change: approved versions never do. Nothing is switched on, no plan is
-- approved and no price changes. Safe to re-run.
-- =============================================================================

-- 1. Free trial credits ---------------------------------------------------------
UPDATE platform.plan_version SET credits = jsonb_set(credits, '{once}', '100'), updated_at = now()
 WHERE plan_key = 'trial' AND status = 'draft' AND credits->'once' = '50'::jsonb;

-- 2. Basic: the two big reports need a credit pack --------------------------------
UPDATE platform.plan_capability pc SET note = 'Needs a credit pack'
  FROM platform.plan_version p
 WHERE p.id = pc.plan_version_id AND p.plan_key = 'starter' AND p.status = 'draft'
   AND pc.capability_id IN ('report.lender', 'report.passport') AND pc.note = '';

-- 3. Unbuilt paid imagery: in no plan for now -----------------------------------
DELETE FROM platform.plan_capability pc USING platform.plan_version p
 WHERE p.id = pc.plan_version_id AND p.status = 'draft'
   AND pc.capability_id IN ('scan.sharp', 'sharp-imagery', 'scan.daily', 'scan.capture');

-- 4. Buyer: action cards and fix-check, when all they need is there -------------------
WITH RECURSIVE want(root) AS (VALUES ('action-cards'), ('fix-check')),
need(root, id) AS (
  SELECT root, root FROM want
  UNION
  SELECT n.root, d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d
)
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, w.root FROM platform.plan_version p, want w
 WHERE p.plan_key = 'buyer' AND p.status = 'draft'
   AND EXISTS (SELECT 1 FROM platform.capability WHERE id = w.root)
   AND NOT EXISTS (SELECT 1 FROM need n WHERE n.root = w.root AND n.id <> w.root
                     AND NOT EXISTS (SELECT 1 FROM platform.plan_capability x
                                      WHERE x.plan_version_id = p.id AND x.capability_id = n.id))
ON CONFLICT DO NOTHING;

-- 5. Radar out of Basic -------------------------------------------------------------
DELETE FROM platform.plan_capability pc USING platform.plan_version p
 WHERE p.id = pc.plan_version_id AND p.plan_key = 'starter' AND p.status = 'draft'
   AND pc.capability_id IN ('scan.radar', 'report.flood');

DO $$
DECLARE bad TEXT;
BEGIN
  WITH RECURSIVE basic AS (
    SELECT pc.capability_id AS id FROM platform.plan_capability pc
      JOIN platform.plan_version p ON p.id = pc.plan_version_id AND p.plan_key = 'starter' AND p.status = 'draft'),
  need(root, id) AS (
    SELECT id, id FROM basic
    UNION
    SELECT n.root, d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d)
  SELECT string_agg(DISTINCT root, ', ') INTO bad FROM need WHERE id IN ('scan.radar', 'report.flood') AND root <> id;
  IF bad IS NOT NULL THEN
    RAISE WARNING '693: Basic still has % that needs radar', bad;
  END IF;
END $$;
