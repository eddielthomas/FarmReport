-- =============================================================================
-- 411_feat_fix-check__more.sql: evidence that fix-check's tests pass.
-- -----------------------------------------------------------------------------
-- Seen passing on 2026-12-18, after the review fixes: tests/unit/fix-check.test.mjs
-- (34) and tests/integration/fix-check.test.mjs (32). Evidence only: this does not
-- switch anything on. Safe to re-run.
-- =============================================================================

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('fix-check', 'tests', 'Fix-check rule and API tests (34 unit, 32 API), 2026-12-18.') ON CONFLICT DO NOTHING;
