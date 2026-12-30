-- =============================================================================
-- 349_reports_any_kind.sql: reports of any kind, and reports about a whole account.
-- -----------------------------------------------------------------------------
-- Report kinds now come from features (farm/features.mjs), and the code checks them.
-- A report with no farm is about the whole account. Safe to re-run.
-- =============================================================================

ALTER TABLE farm.report ALTER COLUMN farm_id DROP NOT NULL;

ALTER TABLE farm.report_schedule DROP CONSTRAINT IF EXISTS report_schedule_report_type_check;

-- One schedule per farm and kind, and one per kind for the whole account.
DROP INDEX IF EXISTS farm.report_schedule_one_active;
CREATE UNIQUE INDEX IF NOT EXISTS report_schedule_one_live
  ON farm.report_schedule (tenant_id, COALESCE(farm_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type) WHERE active;
