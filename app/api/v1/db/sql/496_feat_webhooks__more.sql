-- =============================================================================
-- 496_feat_webhooks__more.sql: the per-account count of tries, kept apart from the
-- messages so that removing an address does not reset it.
-- -----------------------------------------------------------------------------
-- Every try to a customer's address (worker or test button) writes one row here, under
-- a per-account lock, after counting the rows of the last minute. Removing an address
-- deletes its messages but never these, so the cap of tries per minute cannot be got
-- round by removing an address and adding it again. Rows older than an hour are
-- deleted by the worker. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.webhook_try (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_try_tenant_at_idx ON farm.webhook_try (tenant_id, at);

ALTER TABLE farm.webhook_try ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.webhook_try;
CREATE POLICY tenant_iso ON farm.webhook_try
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
