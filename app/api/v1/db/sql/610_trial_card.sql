-- 610: one card, one free trial (owner's decision 2, 2026-12-20).
--
-- A trial account checks a card in a Stripe Checkout page in setup mode: nothing is charged,
-- and the card is detached from Stripe's customer at once. We keep only a keyed hash of
-- Stripe's card fingerprint (billing/trial-card-rules.mjs), never the fingerprint itself.
-- A card claimed by one trial cannot start another for twelve months. Like trial land
-- (350), claims outlive the account: the column is not called tenant_id, so erasing an
-- account (iam/close-account.mjs) leaves them, and there is no foreign key. A claim lasts
-- twelve months (platform.trial_card_months, one place) and is then deleted
-- (platform.trial_card_prune: at each claim, and daily from api/v1/index.mjs).

CREATE TABLE IF NOT EXISTS platform.trial_card (
  card_hash   TEXT PRIMARY KEY,           -- HMAC-SHA256 of Stripe's fingerprint, hex
  account     UUID NOT NULL,              -- the trial that claimed it; no foreign key on purpose
  claimed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON platform.trial_card FROM PUBLIC;
CREATE INDEX IF NOT EXISTS trial_card_claimed_at ON platform.trial_card (claimed_at);

-- How long a claim lasts, in months: the one place this is written.
CREATE OR REPLACE FUNCTION platform.trial_card_months() RETURNS INT
LANGUAGE sql IMMUTABLE AS $$ SELECT 12 $$;

-- Deletes claims that have run out. → how many were deleted.
CREATE OR REPLACE FUNCTION platform.trial_card_prune() RETURNS INT
LANGUAGE plpgsql AS $$
DECLARE n INT;
BEGIN
  DELETE FROM platform.trial_card
   WHERE claimed_at <= now() - make_interval(months => platform.trial_card_months());
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION platform.trial_card_prune() FROM PUBLIC;

-- Each account's own check: done, or refused and why. Erased with the account.
CREATE TABLE IF NOT EXISTS platform.trial_card_check (
  tenant_id   UUID PRIMARY KEY REFERENCES iam.tenant(id) ON DELETE CASCADE,
  state       TEXT NOT NULL CHECK (state IN ('checked', 'refused')),
  reason      TEXT CHECK (reason IN ('card_used', 'wallet', 'not_card')),
  checked_at  TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON platform.trial_card_check FROM PUBLIC;

-- The check pages this account opened: how many today (a cap, so one account cannot test
-- card after card or flood Stripe), and whether Stripe's message for a page has been
-- handled (the screen waits for its own page, not an older answer). Erased with the account.
CREATE TABLE IF NOT EXISTS platform.trial_card_page (
  session_id  TEXT PRIMARY KEY,           -- Stripe's Checkout session id
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS trial_card_page_tenant ON platform.trial_card_page (tenant_id, created_at);
REVOKE ALL ON platform.trial_card_page FROM PUBLIC;

-- Claims a card for an account, inside one short transaction. → 'checked' (claimed now),
-- 'already_checked' (this account's check was done before: nothing changes, so a webhook
-- run twice does nothing twice), or 'card_used' (another trial has it; the account is
-- marked refused). Claims that have run out are deleted first.
CREATE OR REPLACE FUNCTION platform.trial_card_claim(p_tenant UUID, p_hash TEXT)
RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  -- One account checking two cards at once: one waits (the account first, then the card,
  -- always in that order). Two accounts checking the same card: one waits for the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('trial-card-account:' || p_tenant::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('trial-card:' || p_hash, 0));
  PERFORM platform.trial_card_prune();
  IF EXISTS (SELECT 1 FROM platform.trial_card_check WHERE tenant_id = p_tenant AND state = 'checked') THEN
    RETURN 'already_checked';
  END IF;
  IF EXISTS (SELECT 1 FROM platform.trial_card
              WHERE card_hash = p_hash AND account <> p_tenant
                AND claimed_at > now() - make_interval(months => platform.trial_card_months())) THEN
    INSERT INTO platform.trial_card_check (tenant_id, state, reason) VALUES (p_tenant, 'refused', 'card_used')
    ON CONFLICT (tenant_id) DO UPDATE SET state = 'refused', reason = 'card_used', updated_at = now();
    RETURN 'card_used';
  END IF;
  -- Free, or this account's own, or an old claim that has run out: claim it now.
  INSERT INTO platform.trial_card (card_hash, account) VALUES (p_hash, p_tenant)
  ON CONFLICT (card_hash) DO UPDATE SET account = EXCLUDED.account, claimed_at = now()
   WHERE platform.trial_card.account <> EXCLUDED.account;
  INSERT INTO platform.trial_card_check (tenant_id, state, reason, checked_at) VALUES (p_tenant, 'checked', NULL, now())
  ON CONFLICT (tenant_id) DO UPDATE SET state = 'checked', reason = NULL, checked_at = now(), updated_at = now();
  RETURN 'checked';
END $$;
REVOKE ALL ON FUNCTION platform.trial_card_claim(UUID, TEXT) FROM PUBLIC;

-- A card that cannot be checked (a wallet, not a card): the account may try again.
CREATE OR REPLACE FUNCTION platform.trial_card_refuse(p_tenant UUID, p_reason TEXT)
RETURNS TEXT LANGUAGE sql AS $$
  INSERT INTO platform.trial_card_check (tenant_id, state, reason) VALUES (p_tenant, 'refused', p_reason)
  ON CONFLICT (tenant_id) DO UPDATE SET state = 'refused', reason = EXCLUDED.reason, updated_at = now()
   WHERE platform.trial_card_check.state <> 'checked'
  RETURNING 'refused'
$$;
REVOKE ALL ON FUNCTION platform.trial_card_refuse(UUID, TEXT) FROM PUBLIC;

-- Has this account's card been checked? For the access rules (platform/catalogue.mjs):
-- a trial account whose card is not checked may sign in and look around, but not draw
-- zones or run scans. It says only whether a check is done; the caller decides whether
-- the account is on a trial. Inside a customer transaction it answers only for that
-- account, like trial_land_check (350).
CREATE OR REPLACE FUNCTION platform.trial_card_checked(p_tenant UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_set UUID := NULLIF(current_setting('rwr.tenant_id', true), '')::uuid;
BEGIN
  IF v_set IS NOT NULL AND v_set IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'trial_card_checked: not this account' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (SELECT 1 FROM platform.trial_card_check WHERE tenant_id = p_tenant AND state = 'checked');
END $$;
REVOKE ALL ON FUNCTION platform.trial_card_checked(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.trial_card_checked(UUID) TO farm_app;
