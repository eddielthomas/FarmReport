-- =============================================================================
-- 400_feat_attention.sql: which farms and fields need a look first.
-- -----------------------------------------------------------------------------
-- No table: the levels are worked out each time from the alerts and readings that
-- are already stored (farm/features/attention). The empty risk and yield tables of
-- 207_farm_rollup.sql are left as they are; nothing here writes to them.
--
-- Built, not switched on: that is done from the control page. Safe to re-run.
--
-- Tests evidence: on 2026-12-18 the rule's unit tests (35) and the tests through the
-- API (27, tests/integration/attention.test.mjs) passed against the test database.
-- That is the 'tests' gate only; a run on real farms and approved limits are still owed.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Every field in your account, the ones that need a look first at the top, each with the reasons in words.',
  limits_text = 'Worked out from open crop alerts, weather warnings and satellite greenness readings. It is not a risk score, a yield forecast or a dollar figure, and it cannot say why greenness fell. A field with no clear satellite pass in 21 days shows as "no recent reading". A report is always about the day it is made. The limits are starting points and have not been checked on real farms.'
 WHERE id = 'report.attention' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.attention','tests','Attention rule unit tests (35) and API, report and schedule tests (27), 2026-12-18.')
ON CONFLICT DO NOTHING;
