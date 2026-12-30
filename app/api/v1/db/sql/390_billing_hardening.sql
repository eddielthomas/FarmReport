-- =============================================================================
-- 390_billing_hardening.sql: Stripe made safe to switch on (docs/core/pay-foundation.md).
-- -----------------------------------------------------------------------------
-- 1. billing.webhook_event keeps how often an event was tried, the last error and
--    what handling it did. An event counts as done only when `handled` is true;
--    webhook.mjs runs any other again when Stripe retries. claimed_until is the
--    lease a delivery holds while it runs the handlers (no transaction is held).
-- 2. Customer requests (role farm_app) may read their own billing rows and never
--    write them. Only the Stripe webhook and the checkout code write, on the
--    platform connection. The webhook log is not readable by customers at all.
--    Billing tables added later are readable, not writable, by customer connections
--    unless their own migration grants more (330 had made every new one writable).
-- 3. platform.plan_for: the live subscription decides. A checkout that was started
--    and never paid ('incomplete', 'incomplete_expired') does not take away the
--    plan the account had.
-- Safe to re-run.
-- =============================================================================

ALTER TABLE billing.webhook_event
  ADD COLUMN IF NOT EXISTS attempts        INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS processed_at    TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS outcome         TEXT NULL,   -- e.g. synced, ignored, unknown_customer
  ADD COLUMN IF NOT EXISTS claimed_until   TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS webhook_event_open_idx ON billing.webhook_event (received_at) WHERE NOT handled;

REVOKE INSERT, UPDATE, DELETE ON billing.customer, billing.subscription, billing.invoice FROM farm_app;
REVOKE ALL ON billing.webhook_event FROM farm_app;
-- 330 granted farm_app writes on every FUTURE table in schema billing. From here on a new
-- billing table is read-only for customer connections; a migration that needs customer
-- writes (as credit_hold and credit_entry have, from 340/341) grants them itself.
ALTER DEFAULT PRIVILEGES IN SCHEMA billing REVOKE INSERT, UPDATE, DELETE ON TABLES FROM farm_app;

-- Which plan a customer is on.
--   A live subscription (active, trialing, past_due): its plan, newest first.
--   Otherwise, a subscription that really began and has ended or stopped (canceled,
--   unpaid, paused): no plan, whatever was set on the account.
--   Otherwise (none, or only checkouts never paid): the plan set on the account.
CREATE OR REPLACE FUNCTION platform.plan_for(p_tenant UUID) RETURNS UUID
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_key TEXT; v_version UUID;
BEGIN
  SELECT s.plan_key, s.plan_version_id INTO v_key, v_version
    FROM billing.subscription s
   WHERE s.tenant_id = p_tenant AND s.status IN ('active','trialing','past_due')
   ORDER BY s.created_at DESC LIMIT 1;
  IF FOUND THEN
    IF v_version IS NOT NULL THEN RETURN v_version; END IF;
  ELSIF EXISTS (SELECT 1 FROM billing.subscription s
                 WHERE s.tenant_id = p_tenant AND s.status NOT IN ('incomplete','incomplete_expired')) THEN
    RETURN NULL;
  ELSE
    SELECT lower(t.plan) INTO v_key FROM iam.tenant t WHERE t.id = p_tenant;
  END IF;
  v_key := CASE v_key WHEN 'basic' THEN 'starter' WHEN 'pro' THEN 'growth' WHEN 'business' THEN 'enterprise' ELSE v_key END;
  SELECT p.id INTO v_version FROM platform.plan_version p
   WHERE p.plan_key = v_key AND p.status IN ('approved','draft')
   ORDER BY (p.status = 'approved') DESC LIMIT 1;
  RETURN v_version;
END $$;
