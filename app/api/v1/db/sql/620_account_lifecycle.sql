-- =============================================================================
-- 620_account_lifecycle.sql: what an account may do as its payment state changes.
-- -----------------------------------------------------------------------------
-- Owner decisions 1, 4 and 8 (2026-12-20); docs/core/pay-lifecycle.md explains them.
--
-- 1. iam.tenant.trial_ends_at: a trial (an account on the 'trial' plan, as sign-up makes
--    it) lasts the trial plan's free_days (14) from sign-up. Trial accounts that already exist get 14 days FROM THIS MIGRATION, so
--    nobody's trial ends the day this ships.
-- 2. platform.account_status(tenant, now): the one place the account's state is worked
--    out. trial | trial_ended | active | past_due | lapsed | closed.
-- 3. platform.account_lifecycle: when an account lapsed (recorded by the lifecycle
--    worker the first time it sees it). platform.account_notice: which lifecycle emails
--    went out, so each is sent once.
-- 4. platform.access(): read-only accounts (trial_ended, lapsed) may look at everything
--    their last plan showed and do nothing new ('read_only'); closed accounts nothing
--    ('account_closed'); a trial asks platform.trial_card_checked() before a scan
--    ('card_required'). A sixth argument, p_looking, says the request only looks
--    (a GET): it opens a read-only account's pages without changing what a paused
--    feature allows. The five-argument form is kept for every existing caller.
-- Safe to re-run.
-- =============================================================================

-- ---- 1. trial end ---------------------------------------------------------------------
ALTER TABLE iam.tenant ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;

-- Days in a trial: the trial plan's own setting, 14 if it has none.
CREATE OR REPLACE FUNCTION platform.trial_days() RETURNS INT
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT CASE WHEN jsonb_typeof(p.price->'free_days') = 'number'
                               THEN LEAST(365, GREATEST(1, (p.price->>'free_days')::int)) END
                     FROM platform.plan_version p WHERE p.plan_key = 'trial'
                    ORDER BY (p.status = 'approved') DESC, p.version DESC LIMIT 1), 14)
$$;

CREATE OR REPLACE FUNCTION iam.set_trial_end() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.trial_ends_at IS NULL AND lower(NEW.plan) = 'trial' THEN
    NEW.trial_ends_at := COALESCE(NEW.created_at, now()) + make_interval(days => platform.trial_days());
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tenant_trial_end ON iam.tenant;
CREATE TRIGGER tenant_trial_end BEFORE INSERT ON iam.tenant
  FOR EACH ROW EXECUTE FUNCTION iam.set_trial_end();

-- Trials already running: 14 days from now, not from their sign-up.
UPDATE iam.tenant SET trial_ends_at = now() + make_interval(days => platform.trial_days())
 WHERE trial_ends_at IS NULL AND lower(plan) = 'trial' AND deleted_at IS NULL;

-- ---- 3. records ----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform.account_lifecycle (
  tenant_id  UUID PRIMARY KEY REFERENCES iam.tenant(id) ON DELETE CASCADE,
  lapsed_at  TIMESTAMPTZ,              -- when it last became lapsed; cleared when it pays again
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE platform.account_lifecycle ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON platform.account_lifecycle;
CREATE POLICY tenant_iso ON platform.account_lifecycle
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
REVOKE ALL ON platform.account_lifecycle FROM PUBLIC;
GRANT SELECT ON platform.account_lifecycle TO farm_app;   -- read inside account_status()

CREATE TABLE IF NOT EXISTS platform.account_notice (
  tenant_id UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL,             -- trial_ending | trial_ended | payment_failed | lapsed | closing_soon
  event_key TEXT NOT NULL,             -- what it is about: the trial end, the lapse, the invoice attempt
  sent_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, event_key)
);
REVOKE ALL ON platform.account_notice FROM PUBLIC;
REVOKE ALL ON platform.account_notice FROM farm_app;

-- A reopened account (staff reactivate a closed or suspended one) starts afresh: an old
-- lapse no longer counts, so it is not closed again on the worker's next run. If it still
-- has no live subscription, it lapses again from the moment the worker sees it, with a new
-- 30 days and new emails (their keys are the new lapse time).
CREATE OR REPLACE FUNCTION platform.forget_lapse_on_reopen() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
BEGIN
  DELETE FROM platform.account_lifecycle WHERE tenant_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION platform.forget_lapse_on_reopen() FROM PUBLIC;
DROP TRIGGER IF EXISTS tenant_reopen_forgets_lapse ON iam.tenant;
CREATE TRIGGER tenant_reopen_forgets_lapse AFTER UPDATE OF status, deleted_at ON iam.tenant
  FOR EACH ROW
  WHEN ((OLD.status = 'suspended' AND NEW.status IS DISTINCT FROM 'suspended')
        OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL))
  EXECUTE FUNCTION platform.forget_lapse_on_reopen();

-- Billing by agreement: staff set this (by hand, no screen yet) for an account billed
-- outside Stripe. It is then 'active' whatever old Stripe subscriptions say, so it never
-- goes read-only or is closed automatically for an ended subscription. Its plan is still
-- worked out by platform.plan_for() (390), which gives no plan to an account whose Stripe
-- subscription ended: see docs/core/pay-lifecycle.md.
ALTER TABLE iam.tenant ADD COLUMN IF NOT EXISTS billing_by_agreement BOOLEAN NOT NULL DEFAULT false;

-- ---- 2. the state ---------------------------------------------------------------------
--   closed       the account was closed (or suspended by staff)
--   active       billing_by_agreement set by staff, a live subscription (active, trialing),
--                or an account that never had a Stripe subscription and is not on the trial
--   past_due     a live subscription Stripe is retrying: full access
--   lapsed       a subscription that began and ended (canceled, unpaid, paused) and no live one
--   trial        on the trial plan (iam.tenant.plan, which decides access), before trial_ends_at
--   trial_ended  on the trial, after it
-- lapsed_at is the time the lifecycle worker first saw the lapse, or p_now if it has not
-- yet: so closes_at is never earlier than 30 days after anyone could know.
CREATE OR REPLACE FUNCTION platform.account_status(p_tenant UUID, p_now TIMESTAMPTZ DEFAULT now())
RETURNS TABLE (state TEXT, trial_ends_at TIMESTAMPTZ, lapsed_at TIMESTAMPTZ, closes_at TIMESTAMPTZ,
               paid_until TIMESTAMPTZ, cancels_at_period_end BOOLEAN)
LANGUAGE plpgsql STABLE AS $$
#variable_conflict use_column
DECLARE
  t RECORD; s RECORD; v_lap TIMESTAMPTZ;
BEGIN
  SELECT x.status, x.plan, x.deleted_at, x.trial_ends_at AS ends, x.created_at, x.billing_by_agreement AS agreed INTO t
    FROM iam.tenant x WHERE x.id = p_tenant;
  IF NOT FOUND THEN RETURN; END IF;
  IF t.deleted_at IS NOT NULL OR t.status = 'suspended' THEN
    state := 'closed'; RETURN NEXT; RETURN;
  END IF;
  IF t.agreed THEN
    state := 'active'; RETURN NEXT; RETURN;
  END IF;
  SELECT b.status, b.current_period_end, b.cancel_at_period_end INTO s
    FROM billing.subscription b
   WHERE b.tenant_id = p_tenant AND b.status IN ('active','trialing','past_due')
   ORDER BY b.created_at DESC LIMIT 1;
  IF FOUND THEN
    state := CASE WHEN s.status = 'past_due' THEN 'past_due' ELSE 'active' END;
    paid_until := s.current_period_end; cancels_at_period_end := s.cancel_at_period_end;
    RETURN NEXT; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM billing.subscription b
              WHERE b.tenant_id = p_tenant AND b.status NOT IN ('incomplete','incomplete_expired')) THEN
    SELECT l.lapsed_at INTO v_lap FROM platform.account_lifecycle l WHERE l.tenant_id = p_tenant;
    state := 'lapsed';
    lapsed_at := COALESCE(v_lap, p_now);
    closes_at := lapsed_at + interval '30 days';
    RETURN NEXT; RETURN;
  END IF;
  IF lower(t.plan) = 'trial' THEN
    trial_ends_at := COALESCE(t.ends, t.created_at + make_interval(days => platform.trial_days()));
    state := CASE WHEN p_now < trial_ends_at THEN 'trial' ELSE 'trial_ended' END;
    RETURN NEXT; RETURN;
  END IF;
  state := 'active';
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION platform.account_state(p_tenant UUID) RETURNS TEXT
LANGUAGE sql STABLE AS $$ SELECT s.state FROM platform.account_status(p_tenant, now()) s $$;

-- ---- 4. the access check --------------------------------------------------------------
CREATE OR REPLACE FUNCTION platform.access(
  p_capability TEXT, p_tenant UUID, p_farm UUID, p_operator BOOLEAN, p_reading BOOLEAN, p_looking BOOLEAN
) RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE
  c RECORD; v_state TEXT; v_plan UUID;
BEGIN
  FOR c IN
    WITH RECURSIVE need(id) AS (
      SELECT p_capability
      UNION
      SELECT d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d
    )
    SELECT n.id, k.state, (n.id = p_capability) AS is_self,
           EXISTS (SELECT 1 FROM platform.capability_tester t
                    WHERE t.capability_id = n.id AND t.tenant_id = p_tenant
                      AND (t.farm_id IS NULL OR p_farm IS NULL OR t.farm_id = p_farm)) AS tester
      FROM need n LEFT JOIN platform.capability k ON k.id = n.id
     ORDER BY (n.id = p_capability) DESC
  LOOP
    IF c.state = 'on' THEN CONTINUE; END IF;
    IF c.state = 'testing' AND (c.tester OR p_operator) THEN CONTINUE; END IF;
    IF c.state = 'paused' AND p_reading THEN CONTINUE; END IF;
    IF c.state = 'paused' THEN RETURN 'paused'; END IF;
    IF c.state = 'retired' AND c.is_self THEN RETURN 'retired'; END IF;
    RETURN 'not_released';                            -- includes ids that do not exist
  END LOOP;

  v_state := platform.account_state(p_tenant);
  IF v_state = 'closed' AND NOT p_operator THEN RETURN 'account_closed'; END IF;
  IF v_state IN ('trial_ended','lapsed') THEN
    -- Read-only: look at what the last plan showed, nothing new (staff included).
    IF NOT (p_reading OR p_looking) THEN RETURN 'read_only'; END IF;
    IF p_operator THEN RETURN 'ok'; END IF;
    v_plan := platform.history_plan(p_tenant);
  ELSE
    IF p_operator THEN RETURN 'ok'; END IF;
    v_plan := platform.plan_for(p_tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.plan_capability pc
                  WHERE pc.plan_version_id = v_plan AND pc.capability_id = p_capability) THEN
    RETURN 'not_in_plan';
  END IF;
  -- One card, one trial (decision 2): no scan runs on a trial until the card is checked.
  IF v_state = 'trial' AND NOT (p_reading OR p_looking)
     AND EXISTS (SELECT 1 FROM platform.capability k WHERE k.id = p_capability AND k.kind = 'scan')
     AND NOT COALESCE(platform.trial_card_checked(p_tenant), false) THEN
    RETURN 'card_required';
  END IF;
  RETURN 'ok';
END $$;

-- Every existing caller (workers, report schedules, kit.farmsWith) asks with five.
CREATE OR REPLACE FUNCTION platform.access(
  p_capability TEXT, p_tenant UUID, p_farm UUID, p_operator BOOLEAN, p_reading BOOLEAN
) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT platform.access(p_capability, p_tenant, p_farm, p_operator, p_reading, false)
$$;
