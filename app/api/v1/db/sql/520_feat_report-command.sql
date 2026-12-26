-- =============================================================================
-- 520_feat_report-command.sql: the morning view, what needs action first.
-- -----------------------------------------------------------------------------
-- No table: the view is worked out each time from the alerts, readings, forecasts,
-- zones and scan runs already stored (farm/features/report-command). A report made
-- from it is stored whole in farm.report like every other report.
--
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- The 'tests' gate only; a run on real farms and approved wording are still owed.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'The morning view of your whole account: new alerts, weather warnings for the next three days, alerts still open, farms with no recent satellite reading or no fields, and scans that failed, with what needs action first at the top.',
  limits_text = 'Lists crop alerts and weather warnings only, not alerts from other features. What was not checked (not in your plan, or no current forecast) shows a dash, never a zero. No scores, risk figures or dollar amounts. "Since the previous morning" is 6:00 AM yesterday in the time zone most of your farms use, or UTC when none is set. A scheduled daily report runs at the time of day it was first set up, not at a chosen hour, and its email is headed with the past week''s dates. Weather warnings cover the United States only. The 21-day reading limit is a starting point and has not been checked on real farms.'
 WHERE id = 'report.command' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.command','tests','Morning view rule unit tests and API, report and daily schedule tests (tests/integration/report-command.test.mjs), 2026-12-19.')
ON CONFLICT DO NOTHING;
