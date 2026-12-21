-- =============================================================================
-- 619_trial_card_stub.sql: a stand-in for platform.trial_card_checked(tenant).
-- -----------------------------------------------------------------------------
-- The trial card check (owner decision 2) is built in another package, which ships the
-- real function. The account rules (620) ask it before a trial account draws zones or
-- runs scans. Until the real one exists this answers "yes", so nothing changes for
-- customers. It is created ONLY when no such function exists, so it never replaces the
-- real one, whichever migration runs first. To be reconciled when the packages merge
-- (docs/core/pay-lifecycle.md).
-- Safe to re-run.
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'platform' AND p.proname = 'trial_card_checked'
  ) THEN
    EXECUTE $f$
      CREATE FUNCTION platform.trial_card_checked(p_tenant UUID) RETURNS BOOLEAN
      LANGUAGE sql STABLE AS 'SELECT true'
    $f$;
    EXECUTE 'COMMENT ON FUNCTION platform.trial_card_checked(UUID) IS ''Stand-in (619): always true until the trial card check ships.''';
  END IF;
END $$;
