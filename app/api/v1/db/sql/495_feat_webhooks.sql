-- =============================================================================
-- 495_feat_webhooks.sql: addresses of customers' own systems, and the messages we
-- send them when an alert is created or changes and when a report is made.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
--
--   farm.webhook_endpoint   an https address an account owner registered, its signing
--                           secret (encrypted; the key is not in the database), and
--                           whether it is on
--   farm.webhook_message    one message for one address: what was sent, how many
--                           tries, the last answer. This is also the owner's log.
--
-- Adds the catalogue entry `webhooks` and puts it in the draft Business and Buyer
-- plans only. Nothing here sets a state or a price.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.webhook_endpoint (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  -- Checked by the code at every try as well (farm/features/webhooks/rules.mjs).
  url             TEXT NOT NULL CHECK (url ~ '^https://[^[:space:]]+$' AND length(url) <= 500),
  -- AES-256-GCM. Shown to the owner once, when the address is added, and never again.
  secret_sealed   TEXT NOT NULL,
  secret_hint     TEXT NOT NULL CHECK (length(secret_hint) <= 8),   -- its last characters, to tell secrets apart
  status          TEXT NOT NULL DEFAULT 'on' CHECK (status IN ('on', 'off')),
  -- owner: someone switched it off. failures: we did, after messages kept failing.
  off_reason      TEXT NULL CHECK (off_reason IN ('owner', 'failures')),
  -- Messages in a row that used every try. Any delivery sets it back to 0.
  given_up        INTEGER NOT NULL DEFAULT 0 CHECK (given_up >= 0),
  last_ok_at      TIMESTAMPTZ NULL,
  last_failure_at TIMESTAMPTZ NULL,
  created_by      UUID NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'off') = (off_reason IS NOT NULL)),
  UNIQUE (tenant_id, url),
  UNIQUE (id, tenant_id)      -- so a message can only point at an address of its own customer
);

ALTER TABLE farm.webhook_endpoint ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.webhook_endpoint;
CREATE POLICY tenant_iso ON farm.webhook_endpoint
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.webhook_message (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  endpoint_id UUID NOT NULL,
  event_id    BIGINT NULL,                     -- platform.event.id; NULL for a test message
  type        TEXT NOT NULL,                   -- alert.created.v1, alert.updated.v1, report.created.v1, webhook.test.v1
  body        TEXT NOT NULL CHECK (octet_length(body) <= 16384),   -- the exact text that is signed and sent
  -- waiting: to be tried at next_try_at. sending: a try is under way.
  -- sent: the address answered 2xx. failed: given up on; last_error says why.
  status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_try_at TIMESTAMPTZ NULL,
  last_status INTEGER NULL,                    -- the status the address answered with, if it answered
  last_error  TEXT NULL,
  sent_at     TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (endpoint_id, tenant_id) REFERENCES farm.webhook_endpoint (id, tenant_id) ON DELETE CASCADE
);
-- One message per address for one event, however often the event is handed over.
CREATE UNIQUE INDEX IF NOT EXISTS webhook_message_once ON farm.webhook_message (endpoint_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_message_due_idx ON farm.webhook_message (next_try_at) WHERE status IN ('waiting', 'sending');
CREATE INDEX IF NOT EXISTS webhook_message_log_idx ON farm.webhook_message (tenant_id, endpoint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_message_tried_idx ON farm.webhook_message (tenant_id, last_try_at);

ALTER TABLE farm.webhook_message ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.webhook_message;
CREATE POLICY tenant_iso ON farm.webhook_message
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The catalogue entry. State stays 'planned': switching on is the owner's decision.
INSERT INTO platform.capability (sort, id, kind, name, summary, built, limits_text) VALUES
(25, 'webhooks', 'feature', 'Webhooks',
 'Your own systems are told when an alert is created or changes and when a report is made, by a signed message to an https address you choose.',
 true,
 'Messages usually leave within about a minute, not instantly, and can arrive twice or out of order. A message that keeps failing is tried six times over about nine hours, then given up. An address is switched off after three messages in a row are given up, and the account owners are emailed. Up to five addresses per account, https on port 443 only, and never to a private network.')
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('webhooks', 'tests', 'Webhooks rule, sender and API tests, 2026-12-18.') ON CONFLICT DO NOTHING;

-- In the draft Business (enterprise) and Buyer plans only. Approved versions never change.
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, 'webhooks' FROM platform.plan_version p
 WHERE p.plan_key IN ('enterprise', 'buyer') AND p.status = 'draft'
ON CONFLICT DO NOTHING;
