-- =============================================================================
-- 480_feat_customers.sql: what the staff "Customers" page remembers about an account
-- it opened: who its first owner is, and whether their set-up email went out.
-- -----------------------------------------------------------------------------
-- Everything else about an account already has a home, and this page uses it as it is:
--   iam.tenant              the account, its short name, status and plan key
--   platform.plan_for()     which plan version that key means today (340)
--   iam.user_profile        its people
--   iam.tenant_suspension   each suspension, with its reason (118)
--   iam.session             signed-in browsers (343)
--
-- The page is for Report.Farm staff only. It has no catalogue row and nothing to
-- switch on. Additive and safe to run twice.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.customers_setup (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  owner_id    UUID NOT NULL REFERENCES iam.user_profile(id) ON DELETE CASCADE,
  -- not_sent: nothing is known to have gone out, so the page offers to send it.
  -- sent: Keycloak accepted it. not_needed: the owner already had a password.
  email_state TEXT NOT NULL DEFAULT 'not_sent' CHECK (email_state IN ('not_sent', 'sent', 'not_needed')),
  email_at    TIMESTAMPTZ NULL,                    -- when email_state last became sent or not_needed
  opened_by   UUID NULL REFERENCES iam.user_profile(id) ON DELETE SET NULL,
  opened_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id)
);

ALTER TABLE farm.customers_setup ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.customers_setup;
CREATE POLICY tenant_iso ON farm.customers_setup
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- Staff write this on the platform's own connection. No customer request needs it.
REVOKE ALL ON farm.customers_setup FROM farm_app;
