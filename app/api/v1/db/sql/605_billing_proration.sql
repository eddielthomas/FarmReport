-- =============================================================================
-- 605_billing_proration.sql: changes in the middle of a paid period
-- (docs/core/pay-proration.md, owner's decision of 2026-12-21).
-- -----------------------------------------------------------------------------
-- billing.quantity_peak  the most each subscription has been billed at in each period
--                        (acres, supplier farms, Pro band). More than this is charged
--                        now, pro-rata; anything up to it was already paid, so a zone
--                        deleted and drawn again is never charged twice. Written by the
--                        platform connection only.
-- billing.plan_switch    a switch to a cheaper plan waiting for the renewal: the Stripe
--                        subscription schedule this app made for it, what it switches to
--                        and when. Only schedules listed here are changed by the app; one
--                        made by staff in the Stripe dashboard is left alone. The account
--                        can read its own (the billing screen says what is coming).
-- Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS billing.quantity_peak (
  stripe_subscription_id TEXT NOT NULL,
  period_start           TIMESTAMPTZ NOT NULL,
  tenant_id              UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  stripe_price_id        TEXT NOT NULL,
  quantity               INTEGER NOT NULL,
  peak_cents             BIGINT NOT NULL,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (stripe_subscription_id, period_start)
);
CREATE INDEX IF NOT EXISTS quantity_peak_tenant ON billing.quantity_peak (tenant_id);
ALTER TABLE billing.quantity_peak ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON billing.quantity_peak;
CREATE POLICY tenant_iso ON billing.quantity_peak
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
REVOKE ALL ON billing.quantity_peak FROM farm_app;

CREATE TABLE IF NOT EXISTS billing.plan_switch (
  stripe_schedule_id     TEXT PRIMARY KEY,
  stripe_subscription_id TEXT NOT NULL,
  tenant_id              UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  plan_key               TEXT NOT NULL,
  stripe_price_id        TEXT NOT NULL,
  quantity               INTEGER NOT NULL,
  takes_effect           TIMESTAMPTZ NULL,
  status                 TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled','done')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_switch_tenant ON billing.plan_switch (tenant_id, status);
ALTER TABLE billing.plan_switch ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON billing.plan_switch;
CREATE POLICY tenant_iso ON billing.plan_switch
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
REVOKE ALL ON billing.plan_switch FROM farm_app;
GRANT SELECT ON billing.plan_switch TO farm_app;
