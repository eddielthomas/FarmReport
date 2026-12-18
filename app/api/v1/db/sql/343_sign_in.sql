-- =============================================================================
-- 343_sign_in.sql: real sign-in through Keycloak.
-- -----------------------------------------------------------------------------
-- Keycloak proves who someone is. This database decides what they may do:
-- iam.user_profile.roles is never overwritten by signing in.
-- =============================================================================

ALTER TABLE iam.user_profile
  ADD COLUMN IF NOT EXISTS keycloak_user_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS invited_by       UUID NULL REFERENCES iam.user_profile(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invited_at       TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_login_at    TIMESTAMPTZ NULL;
-- One person may belong to several accounts, once each.
CREATE UNIQUE INDEX IF NOT EXISTS user_profile_keycloak_uniq
  ON iam.user_profile (tenant_id, keycloak_user_id) WHERE keycloak_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_profile_email_idx ON iam.user_profile (lower(email));

-- Signed-in browsers. The cookie holds a random token; only its hash is stored, so a
-- copy of this table cannot be used to sign in.
CREATE TABLE IF NOT EXISTS iam.session (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     TEXT NOT NULL UNIQUE,
  user_id        UUID NOT NULL REFERENCES iam.user_profile(id) ON DELETE CASCADE,
  tenant_id      UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  keycloak_sid   TEXT NULL,          -- Keycloak's own session, for signing out everywhere
  id_token       TEXT NULL,          -- lets sign-out skip Keycloak's "are you sure?" page
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ NULL,
  revoked_reason TEXT NULL,
  ip             INET NULL,
  user_agent     TEXT NULL
);
CREATE INDEX IF NOT EXISTS session_user_idx ON iam.session (user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS session_kc_idx   ON iam.session (keycloak_sid) WHERE revoked_at IS NULL;
ALTER TABLE iam.session ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON iam.session;
CREATE POLICY tenant_iso ON iam.session USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
-- Customer queries never need it. Sessions are looked up before the customer is known.
REVOKE ALL ON iam.session FROM farm_app;

-- The pilot access code shipped in a public script. It opens nothing any more.
UPDATE iam.access_code SET revoked_at = now() WHERE revoked_at IS NULL;
