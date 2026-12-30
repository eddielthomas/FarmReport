-- =============================================================================
-- 393: the report library's account-wide pages, newest first.
-- app/api/v1/farm/reports.mjs lists farm.report by tenant ORDER BY created_at DESC,
-- id DESC (with or without a kind, and before a cursor). The only index was per farm
-- (204: tenant_id, farm_id, created_at DESC), so an account-wide page sorted every
-- report the account has. Speed only; nothing reads differently.
-- Built in the migration's transaction (not CONCURRENTLY): it holds writes to
-- farm.report for as long as the build takes, which is short at today's sizes.
-- Safe to run twice. Notes: docs/core/report-library.md, docs/core/join-data.md.
-- =============================================================================
CREATE INDEX IF NOT EXISTS farm_report_tenant_created_idx
  ON farm.report (tenant_id, created_at DESC, id DESC);
