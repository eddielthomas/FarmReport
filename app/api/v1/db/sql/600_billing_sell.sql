-- =============================================================================
-- 600_billing_sell.sql: selling plans and credit packs through Stripe
-- (docs/core/pay-sell.md).
-- -----------------------------------------------------------------------------
-- platform.credit_pack   credit packs, versioned like plans: a draft can change, an
--                        approved version never does, and only approved ones are sold.
-- billing.stripe_price   which Stripe Price sells which plan version (one per slot:
--                        monthly, yearly, an acre band, per acre, per supplier farm) or
--                        pack, with what it charges. Each price belongs to one version,
--                        so a subscription's price says exactly which version the
--                        customer bought, and they keep it.
-- Nothing here approves anything or changes a price: the packs start as drafts with
-- the amounts already written in platform.setting 'credit_packs' (341).
-- Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.credit_pack (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_key    TEXT NOT NULL CHECK (pack_key ~ '^[a-z0-9-]{1,40}$'),
  version     INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded')),
  name        TEXT NOT NULL,
  credits     INTEGER NOT NULL CHECK (credits > 0),
  usd         NUMERIC(12,2) NOT NULL CHECK (usd > 0),
  sort        INTEGER NOT NULL DEFAULT 0,
  approved_by UUID NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pack_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_pack_one_draft    ON platform.credit_pack (pack_key) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS credit_pack_one_approved ON platform.credit_pack (pack_key) WHERE status = 'approved';
GRANT SELECT ON platform.credit_pack TO farm_app;

INSERT INTO platform.credit_pack (pack_key, version, name, credits, usd, sort)
SELECT 'credits-' || (p->>'credits'), 1, to_char((p->>'credits')::int, 'FM999,999,999') || ' credits',
       (p->>'credits')::int, (p->>'usd')::numeric, row_number() OVER (ORDER BY (p->>'credits')::int)
  FROM platform.setting s, jsonb_array_elements(s.value) p
 WHERE s.key = 'credit_packs'
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS billing.stripe_price (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_version_id   UUID NULL REFERENCES platform.plan_version(id) ON DELETE CASCADE,
  pack_id           UUID NULL REFERENCES platform.credit_pack(id) ON DELETE CASCADE,
  slot              TEXT NOT NULL,                 -- monthly, yearly, band:160, per_acre, per_supplier_farm, pack
  shape             TEXT NOT NULL CHECK (shape IN ('flat','acre_band','per_acre','per_supplier_farm','pack')),
  stripe_price_id   TEXT NOT NULL UNIQUE,
  stripe_product_id TEXT NOT NULL,
  currency          TEXT NOT NULL,
  billing_interval  TEXT NULL CHECK (billing_interval IN ('month','year')),   -- NULL: paid once (packs)
  amount_cents      BIGINT NULL,                   -- flat, band, pack: the price; per unit: one unit
  minimum_cents     BIGINT NULL,                   -- per unit: the yearly minimum
  band_up_to        INTEGER NULL,                  -- acre band: its top, in acres
  tiers             JSONB NULL,                    -- per unit: Stripe's tiers as checked
  checked_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((plan_version_id IS NULL) <> (pack_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS stripe_price_plan_slot ON billing.stripe_price (plan_version_id, slot) WHERE plan_version_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS stripe_price_pack      ON billing.stripe_price (pack_id) WHERE pack_id IS NOT NULL;
-- Read-only for customer connections (390's default for new billing tables): written
-- only on the platform connection, by the control page and the setup script.
REVOKE INSERT, UPDATE, DELETE ON billing.stripe_price FROM farm_app;
GRANT SELECT ON billing.stripe_price TO farm_app;
