-- =============================================================================
-- 672_lapsed_erase_at_close.sql: a lapsed account is closed AND erased at day 30.
-- -----------------------------------------------------------------------------
-- Owner decision of 2026-12-28: an account whose paid plan ended (cancelled, or unpaid
-- after Stripe's retries) is read-only for 30 days, then closed and erased that day, not
-- closed at day 30 and erased 30 days later. Backup copies are still deleted within a
-- further 35 days. An owner's own close keeps its 30 days to change their mind.
--
-- iam.tenant.erase_grace_days: how long after its close (deleted_at) a closed account is
-- erased. Set by the close (iam/close-account.mjs closeIn): 30 for an owner's close, 0 for
-- a lapsed account. NULL (accounts closed before this migration) keeps the old rule,
-- 30 days, the date those owners were sent. Cleared when the account is reopened, so a
-- later close sets it afresh.
-- Safe to re-run.
-- =============================================================================

ALTER TABLE iam.tenant ADD COLUMN IF NOT EXISTS erase_grace_days INT CHECK (erase_grace_days >= 0);

CREATE OR REPLACE FUNCTION iam.clear_erase_on_reopen() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    NEW.erase_grace_days := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tenant_reopen_clears_erase ON iam.tenant;
CREATE TRIGGER tenant_reopen_clears_erase BEFORE UPDATE OF deleted_at ON iam.tenant
  FOR EACH ROW EXECUTE FUNCTION iam.clear_erase_on_reopen();
