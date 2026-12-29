-- =============================================================================
-- 691_catalogue_tweaks.sql: owner's decisions of 2026-12-29 on the catalogue.
-- -----------------------------------------------------------------------------
--   1. platform.alert_kind_email  an email switch per alert kind. A kind listed here is
--      shown on screen always and emailed only while its switch is on. A kind not listed
--      is emailed exactly as before (farm/kit.mjs raiseAlerts). 'water-late' (water-arrival)
--      is listed, off: switching it on is the owner's later decision (control page).
--   2. drainage-watch depends on land-profile as well as response-iq.
--   3. regional-intel is in every draft plan.
--   4. canal-watch is in exactly the draft plans that have ground-iq.
-- Only draft plans change: approved versions never do. Nothing is switched on, no plan is
-- approved and no price changes. Safe to re-run.
-- =============================================================================

-- 1. Alert email switches -------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.alert_kind_email (
  kind          TEXT PRIMARY KEY CHECK (kind ~ '^[a-z0-9][a-z0-9-]{0,63}$'),   -- farm.alert.category
  capability_id TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  emails        BOOLEAN NOT NULL DEFAULT false,
  reason        TEXT NOT NULL DEFAULT '',
  updated_by    UUID NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Read inside the customer's transaction when an alert is raised; written only by staff.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app') THEN
    GRANT SELECT ON platform.alert_kind_email TO farm_app;
    REVOKE INSERT, UPDATE, DELETE ON platform.alert_kind_email FROM farm_app;
  END IF;
END $$;

INSERT INTO platform.alert_kind_email (kind, capability_id, emails, reason) VALUES
('water-late', 'water-arrival', false, 'Owner, 2026-12-29: shown on screen; emailed only once this is switched on.')
ON CONFLICT (kind) DO NOTHING;

-- The customer-facing limits said these were emailed. The new wording is not approved,
-- so a recorded approval of the old wording is removed with it (as the control page does).
WITH changed AS (
  UPDATE platform.capability
     SET limits_text = replace(limits_text, 'Late waterings of the last 14 days raise a farm alert, emailed like other alerts.',
                               'Late waterings of the last 14 days raise a farm alert, shown on screen. It is not emailed until Report.Farm switches its emails on.'),
         updated_at = now()
   WHERE id = 'water-arrival' AND position('emailed like other alerts.' IN limits_text) > 0
  RETURNING id)
DELETE FROM platform.capability_check k USING changed WHERE k.capability_id = changed.id AND k.gate = 'limits';

-- 2. Drainage watch needs the soil and land profile -----------------------------
UPDATE platform.capability SET depends_on = array_append(depends_on, 'land-profile'), updated_at = now()
 WHERE id = 'drainage-watch' AND NOT ('land-profile' = ANY(depends_on))
   AND EXISTS (SELECT 1 FROM platform.capability WHERE id = 'land-profile');

-- 3. Regional trends in every draft plan ----------------------------------------
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, 'regional-intel' FROM platform.plan_version p
 WHERE p.status = 'draft' AND EXISTS (SELECT 1 FROM platform.capability WHERE id = 'regional-intel')
ON CONFLICT DO NOTHING;

-- 4. Canal watch goes where ground movement goes ---------------------------------
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT pc.plan_version_id, 'canal-watch' FROM platform.plan_capability pc
  JOIN platform.plan_version p ON p.id = pc.plan_version_id AND p.status = 'draft'
 WHERE pc.capability_id = 'ground-iq' AND EXISTS (SELECT 1 FROM platform.capability WHERE id = 'canal-watch')
ON CONFLICT DO NOTHING;
DELETE FROM platform.plan_capability pc USING platform.plan_version p
 WHERE p.id = pc.plan_version_id AND p.status = 'draft' AND pc.capability_id = 'canal-watch'
   AND NOT EXISTS (SELECT 1 FROM platform.plan_capability g WHERE g.plan_version_id = pc.plan_version_id AND g.capability_id = 'ground-iq');
