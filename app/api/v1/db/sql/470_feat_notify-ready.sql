-- =============================================================================
-- 470_feat_notify-ready.sql: remember who has been told that something is ready.
-- -----------------------------------------------------------------------------
-- "Tell me when it's ready" is stored in platform.capability_interest (340). The
-- notify-ready worker emails each person once and records it here, so it never
-- repeats. NULL: not told yet.
--
-- A customer's connection (farm_app) may add and remove its own rows in this table
-- but has no UPDATE on it (340), so only the platform's own connection can set this.
-- Safe to re-run. Adds one column; changes nothing that exists.
-- =============================================================================

ALTER TABLE platform.capability_interest ADD COLUMN IF NOT EXISTS told_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN platform.capability_interest.told_at IS
  'When the "it is ready" email for this request was queued. NULL: not told yet.';
