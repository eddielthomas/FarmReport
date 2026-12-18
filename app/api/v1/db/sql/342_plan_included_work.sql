-- 342_plan_included_work.sql: a plan can cover a scan or report in its price.
-- Work marked `included` uses no credits for customers on that plan version.
ALTER TABLE platform.plan_capability ADD COLUMN IF NOT EXISTS included BOOLEAN NOT NULL DEFAULT false;

-- What one unit costs THIS customer. NULL: no price decided yet.
CREATE OR REPLACE FUNCTION platform.credits_for(p_capability TEXT, p_tenant UUID) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (
           SELECT 1 FROM platform.plan_capability pc
            WHERE pc.plan_version_id = platform.plan_for(p_tenant) AND pc.capability_id = p_capability AND pc.included)
         THEN 0 ELSE c.credits END
    FROM platform.capability c WHERE c.id = p_capability
$$;

-- Decided 2026-12-17: buyers pay per supplier farm, and crop health is part of that.
UPDATE platform.plan_capability pc SET included = true
  FROM platform.plan_version p
 WHERE p.id = pc.plan_version_id AND p.plan_key = 'buyer' AND p.status = 'draft' AND pc.capability_id = 'scan.optical';
