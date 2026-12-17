-- =============================================================================
-- 340_platform_catalogue.sql: one list of everything the platform can do, who may
-- use it, and what it costs.
-- -----------------------------------------------------------------------------
-- platform.capability     a feature, scan or report, and its release state
-- platform.plan_version   what a plan costs and includes; approved versions are fixed
-- platform.access()       the ONE answer to "may this customer use this?"
-- billing.credit_*        credits granted, held while work runs, then kept or returned
--
-- The platform.* tables belong to the operator, not to a customer. Customer
-- requests (role farm_app) may read them and never write them.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS platform;

CREATE TABLE IF NOT EXISTS platform.capability (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('feature','scan','report')),
  name        TEXT NOT NULL,
  summary     TEXT NOT NULL,
  -- planned: not usable. testing: chosen farms only. on: every plan that includes it.
  -- paused: no new work, history stays readable. retired: gone.
  state       TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','testing','on','paused','retired')),
  -- Set by the migration that ships the code. Nothing unbuilt can leave 'planned'.
  built       BOOLEAN NOT NULL DEFAULT false,
  depends_on  TEXT[] NOT NULL DEFAULT '{}',
  credits     INTEGER NULL CHECK (credits >= 0),       -- NULL: no price decided yet
  unit        TEXT NULL CHECK (unit IN ('per_50_acres_pass','each','acre_month','acre')),
  limits_text TEXT NOT NULL DEFAULT '',                -- what it cannot do, in plain words
  visible     BOOLEAN NOT NULL DEFAULT true,           -- false: never listed to customers
  sort        INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Evidence that must exist before something can be switched on.
CREATE TABLE IF NOT EXISTS platform.capability_check (
  capability_id TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  gate          TEXT NOT NULL CHECK (gate IN ('tests','real_run','limits','cost')),
  evidence      TEXT NOT NULL CHECK (length(trim(evidence)) > 0),
  cost_usd      NUMERIC NULL CHECK (cost_usd >= 0),    -- gate 'cost' only: measured cost of one unit
  recorded_by   UUID NULL,
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (capability_id, gate),
  CHECK ((gate = 'cost') = (cost_usd IS NOT NULL))
);

-- Every switch, for good.
CREATE TABLE IF NOT EXISTS platform.capability_event (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  capability_id TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  from_state    TEXT NOT NULL,
  to_state      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  actor_id      UUID NULL,
  at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who may use something while it is in testing. No farm: all of that customer's farms.
CREATE TABLE IF NOT EXISTS platform.capability_tester (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  capability_id TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS capability_tester_uniq
  ON platform.capability_tester (capability_id, tenant_id, COALESCE(farm_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- "Tell me when it's ready."
CREATE TABLE IF NOT EXISTS platform.capability_interest (
  capability_id TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL,
  at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (capability_id, tenant_id, user_id)
);

-- Plans. An approved version never changes: edits start a new draft, and a customer
-- keeps the version they bought.
CREATE TABLE IF NOT EXISTS platform.plan_version (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key    TEXT NOT NULL CHECK (plan_key IN ('trial','starter','growth','enterprise','buyer')),
  version     INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','superseded')),
  name        TEXT NOT NULL,
  audience    TEXT NOT NULL,
  price       JSONB NOT NULL,
  limits      JSONB NOT NULL,
  credits     JSONB NOT NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  approved_by UUID NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (plan_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_version_one_draft    ON platform.plan_version (plan_key) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS plan_version_one_approved ON platform.plan_version (plan_key) WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS platform.plan_capability (
  plan_version_id UUID NOT NULL REFERENCES platform.plan_version(id) ON DELETE CASCADE,
  capability_id   TEXT NOT NULL REFERENCES platform.capability(id) ON DELETE CASCADE,
  note            TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (plan_version_id, capability_id)
);

CREATE TABLE IF NOT EXISTS platform.setting (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE billing.subscription
  ADD COLUMN IF NOT EXISTS plan_version_id UUID NULL REFERENCES platform.plan_version(id);

-- ---- credits -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS billing.credit_lot (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  source     TEXT NOT NULL CHECK (source IN ('plan','pack','adjustment')),
  ref        TEXT NOT NULL,                       -- stops the same grant landing twice
  credits    INTEGER NOT NULL CHECK (credits > 0),
  remaining  INTEGER NOT NULL CHECK (remaining >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (remaining <= credits),
  UNIQUE (tenant_id, ref)
);
CREATE INDEX IF NOT EXISTS credit_lot_open_idx ON billing.credit_lot (tenant_id, expires_at) WHERE remaining > 0;

CREATE TABLE IF NOT EXISTS billing.credit_hold (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  capability_id TEXT NOT NULL REFERENCES platform.capability(id),
  farm_id       UUID NULL,
  ref           TEXT NOT NULL,                    -- the piece of work this pays for
  -- held: work running. settled: finished, `used` is what it cost.
  status        TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held','settled')),
  -- false: prices are still a draft, so this only records what it would have cost.
  charged       BOOLEAN NOT NULL,
  held          INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
  used          INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at    TIMESTAMPTZ NULL,
  CHECK (NOT charged OR used <= held),
  UNIQUE (tenant_id, ref)
);
CREATE INDEX IF NOT EXISTS credit_hold_open_idx ON billing.credit_hold (created_at) WHERE status = 'held';

CREATE TABLE IF NOT EXISTS billing.credit_entry (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  lot_id     UUID NOT NULL REFERENCES billing.credit_lot(id) ON DELETE CASCADE,
  hold_id    UUID NULL REFERENCES billing.credit_hold(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('grant','hold','return')),
  delta      INTEGER NOT NULL CHECK (delta <> 0),
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credit_entry_tenant_idx ON billing.credit_entry (tenant_id, at DESC);
CREATE INDEX IF NOT EXISTS credit_entry_hold_idx   ON billing.credit_entry (hold_id);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing.credit_lot','billing.credit_hold','billing.credit_entry',
                           'platform.capability_tester','platform.capability_interest']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_iso ON %s', t);
    EXECUTE format(
      'CREATE POLICY tenant_iso ON %s USING (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA platform TO farm_app;
GRANT SELECT ON ALL TABLES IN SCHEMA platform TO farm_app;
GRANT INSERT, DELETE ON platform.capability_interest TO farm_app;
REVOKE UPDATE, DELETE ON billing.credit_entry FROM farm_app;   -- history is never rewritten

-- ---- which plan a customer is on ---------------------------------------------
-- A subscription decides, if there has ever been one; a cancelled customer does not
-- fall back to anything. Otherwise the plan an operator set on the customer counts.
-- No recognised plan means no plan.
CREATE OR REPLACE FUNCTION platform.plan_for(p_tenant UUID) RETURNS UUID
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_key TEXT; v_version UUID; v_status TEXT;
BEGIN
  SELECT s.plan_key, s.plan_version_id, s.status INTO v_key, v_version, v_status
    FROM billing.subscription s WHERE s.tenant_id = p_tenant ORDER BY s.created_at DESC LIMIT 1;
  IF FOUND THEN
    IF v_status NOT IN ('active','trialing','past_due') THEN RETURN NULL; END IF;
    IF v_version IS NOT NULL THEN RETURN v_version; END IF;
  ELSE
    SELECT lower(t.plan) INTO v_key FROM iam.tenant t WHERE t.id = p_tenant;
  END IF;
  v_key := CASE v_key WHEN 'basic' THEN 'starter' WHEN 'pro' THEN 'growth' WHEN 'business' THEN 'enterprise' ELSE v_key END;
  SELECT p.id INTO v_version FROM platform.plan_version p
   WHERE p.plan_key = v_key AND p.status IN ('approved','draft')
   ORDER BY (p.status = 'approved') DESC LIMIT 1;
  RETURN v_version;
END $$;

-- ---- the one access check ------------------------------------------------------
-- Returns 'ok' or the first reason it is not. Order: exists, released, everything it
-- depends on is released, plan includes it.
--   p_farm      NULL when the question is not about one farm
--   p_operator  platform staff may use things in testing and outside the plan
--   p_reading   looking at what already exists: paused items still answer
CREATE OR REPLACE FUNCTION platform.access(
  p_capability TEXT, p_tenant UUID, p_farm UUID, p_operator BOOLEAN, p_reading BOOLEAN
) RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE
  c RECORD;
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
  IF p_operator THEN RETURN 'ok'; END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.plan_capability pc
                  WHERE pc.plan_version_id = platform.plan_for(p_tenant) AND pc.capability_id = p_capability) THEN
    RETURN 'not_in_plan';
  END IF;
  RETURN 'ok';
END $$;

ALTER TABLE farm.report_schedule ADD COLUMN IF NOT EXISTS last_skip_reason TEXT NULL;

-- ---- scans: one open run per farm and scan -------------------------------------
UPDATE farm.scan SET source = 'scan.optical' WHERE source = 'crop-reader';
DROP INDEX IF EXISTS farm.farm_scan_one_open_crop_run;
CREATE UNIQUE INDEX IF NOT EXISTS farm_scan_one_open_run ON farm.scan (farm_id, source) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS farm_scan_recent_idx ON farm.scan (farm_id, source, started_at DESC);
