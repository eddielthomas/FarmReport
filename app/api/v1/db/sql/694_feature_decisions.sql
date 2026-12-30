-- =============================================================================
-- 694_feature_decisions.sql: owner's decisions of 2026-12-29 on two features.
-- -----------------------------------------------------------------------------
--   1. Regional trends: the words a farm says yes to are approved as written (version r1,
--      agreement.mjs). The customer-facing limits stop saying the wording is a draft. As
--      for farm-consent (671), only that sentence goes and only while it is there; the
--      recorded approval of the limits is kept, because the owner approved the words.
--      A yes given to the draft (r1-draft) is not a yes to r1: the server compares the
--      version, so nothing in the database changes for it.
--   2. Late water (water-arrival): its 'water-late' alerts are emailed as well as shown,
--      once the feature is on. The switch per kind stays, so staff can still turn the
--      emails off. Only flipped while no member of staff has set it since 691. The limits
--      say so; reworded limits lose their recorded approval, as on the control page.
-- Nothing is switched on, no plan is approved and no price changes. Safe to re-run.
-- =============================================================================

-- 1. Regional trends: the wording is approved ------------------------------------
UPDATE platform.capability
   SET limits_text = replace(limits_text, ' The wording farms agree to is a draft and is not approved.', ''),
       updated_at = now()
 WHERE id = 'regional-intel'
   AND position('The wording farms agree to is a draft and is not approved.' IN limits_text) > 0;

-- 2. Late-water alerts are emailed ------------------------------------------------
UPDATE platform.alert_kind_email
   SET emails = true,
       reason = 'Owner, 2026-12-29: emailed as well as shown once water arrival is on. Staff can switch the emails off here.',
       updated_at = now()
 WHERE kind = 'water-late' AND NOT emails AND updated_by IS NULL;

WITH changed AS (
  UPDATE platform.capability
     SET limits_text = replace(limits_text, 'Late waterings of the last 14 days raise a farm alert, shown on screen. It is not emailed until Report.Farm switches its emails on.',
                               'Late waterings of the last 14 days raise a farm alert, shown on screen and emailed to the people who get farm alerts. Report.Farm can switch these emails off.'),
         updated_at = now()
   WHERE id = 'water-arrival' AND position('It is not emailed until Report.Farm switches its emails on.' IN limits_text) > 0
  RETURNING id)
DELETE FROM platform.capability_check k USING changed WHERE k.capability_id = changed.id AND k.gate = 'limits';
