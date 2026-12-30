-- =============================================================================
-- 370_history.sql: how far back greenness goes.
-- -----------------------------------------------------------------------------
-- 1. platform.history_from(tenant): the first moment a customer's plan shows. Readings
--    before it are kept, never shown. The same rule is in farm/history-rules.mjs.
-- 2. farm.history_chunk: past seasons read in the background, one zone and one
--    calendar year each, so a season is never read twice and a restart picks up
--    where it stopped. Free to the customer; farm/history.mjs explains the budget.
-- Safe to re-run.
-- =============================================================================

-- The plan whose history_years counts: the current plan, or when there is none (a
-- subscription cancelled, unpaid or incomplete) the plan of the customer's latest
-- subscription. So letting a plan lapse never shows more than the plan did.
CREATE OR REPLACE FUNCTION platform.history_plan(p_tenant UUID) RETURNS UUID
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(platform.plan_for(p_tenant), (
    SELECT COALESCE(s.plan_version_id, (
             SELECT p.id FROM platform.plan_version p
              WHERE p.plan_key = CASE lower(s.plan_key) WHEN 'basic' THEN 'starter' WHEN 'pro' THEN 'growth'
                                   WHEN 'business' THEN 'enterprise' ELSE lower(s.plan_key) END
                AND p.status IN ('approved','draft')
              ORDER BY (p.status = 'approved') DESC LIMIT 1))
      FROM billing.subscription s WHERE s.tenant_id = p_tenant ORDER BY s.created_at DESC LIMIT 1))
$$;

-- January 1 of (this year - history_years), in UTC. A plan without history_years:
-- -infinity (no limit). No plan at all, current or last: January 1 of this year, the
-- most cautious answer (decision for the owner, docs/core/history.md).
-- Use it as a scalar subquery, `>= (SELECT platform.history_from($1))`, so it is worked
-- out once per query and not once per row.
CREATE OR REPLACE FUNCTION platform.history_from(p_tenant UUID) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN p.id IS NULL THEN make_timestamptz(EXTRACT(YEAR FROM now() AT TIME ZONE 'UTC')::int, 1, 1, 0, 0, 0, 'UTC')
           WHEN jsonb_typeof(p.limits->'history_years') = 'number' THEN make_timestamptz(
             EXTRACT(YEAR FROM now() AT TIME ZONE 'UTC')::int
               - LEAST(1000, GREATEST(0, floor((p.limits->>'history_years')::numeric)))::int,
             1, 1, 0, 0, 0, 'UTC')
           ELSE '-infinity'::timestamptz
         END
    FROM (SELECT platform.history_plan(p_tenant) AS id) x
    LEFT JOIN platform.plan_version p ON p.id = x.id
$$;

CREATE TABLE IF NOT EXISTS farm.history_chunk (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id     UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  season      INT  NOT NULL CHECK (season BETWEEN 2017 AND 2200),
  starts      DATE NOT NULL,
  ends        DATE NOT NULL CHECK (ends >= starts),
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  attempts    INT  NOT NULL DEFAULT 0,
  next_try_at TIMESTAMPTZ NULL,
  started_at  TIMESTAMPTZ NULL,
  finished_at TIMESTAMPTZ NULL,
  readings    INT  NULL,
  errors      INT  NULL,          -- passes the reader could not read, on a season kept as read
  error       TEXT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (zone_id, season)
);
ALTER TABLE farm.history_chunk ADD COLUMN IF NOT EXISTS errors INT NULL;
CREATE INDEX IF NOT EXISTS history_chunk_due_idx ON farm.history_chunk (status, farm_id, season);
CREATE INDEX IF NOT EXISTS history_chunk_started_idx ON farm.history_chunk (started_at);
CREATE INDEX IF NOT EXISTS history_chunk_farm_idx ON farm.history_chunk (tenant_id, farm_id);

ALTER TABLE farm.history_chunk ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.history_chunk;
CREATE POLICY tenant_iso ON farm.history_chunk
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON farm.history_chunk TO farm_app;
