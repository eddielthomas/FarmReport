-- =============================================================================
-- 360_executive_report.sql: honest words for the rebuilt executive summary.
-- -----------------------------------------------------------------------------
-- The report is now made by farm/report-executive.mjs. Only its description changes
-- here: its state, price and plans are left as they are. Safe to run twice.
-- =============================================================================

UPDATE platform.capability SET
  summary = 'One farm on a page: its open alerts, weather warnings and each field''s change in greenness, and how it compares with the other farms in your account that grow the same crop. Share it by link or have it emailed every week or month.',
  limits_text = 'No risk scores and no yield, quality or money figures. Greenness shows change, not its cause. A farm is placed among others only when at least five other farms growing the same crop have satellite readings for the period; otherwise the report says there are too few to compare. Only farms in your own account are compared.'
 WHERE id = 'report.executive';
