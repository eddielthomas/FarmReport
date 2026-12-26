-- =============================================================================
-- 655_feat_action-cards-visits.sql: field visits, part of action cards (RF2, 2026-12-23).
-- -----------------------------------------------------------------------------
-- Owner's decision of 2026-12-23: field visits grow the existing action cards; there is
-- no new catalogue row. The routes are in farm/features/action-cards/visits.mjs and are
-- behind FARM_RF2=1. Nothing is switched on here, and action cards' own wording in the
-- catalogue is left as it is until visits are switched on for customers.
--
-- One row per visit. Each part of it has its own person and time. Nothing is deleted:
-- a visit that found nothing is kept like any other. `version` goes up by one with
-- every change, so a change made from an old copy (offline) can be refused.
-- `client_id` is made by the device, so a visit sent twice is stored once.
-- Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.field_visit (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id            UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  -- A removed zone or alert leaves the visit in place, with no zone or alert.
  zone_id            UUID NULL REFERENCES farm.zone(id) ON DELETE SET NULL,
  alert_id           UUID NULL REFERENCES farm.alert(id) ON DELETE SET NULL,
  follows_id         UUID NULL REFERENCES farm.field_visit(id) ON DELETE SET NULL,   -- a return visit
  client_id          UUID NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('requested', 'sample')),
  -- A sample visit: how its zone was chosen at random (visits-rules.mjs pickSample).
  sample_seed        TEXT NULL CHECK (sample_seed ~ '^[0-9a-f]{32}$'),
  sample_pool        INTEGER NULL CHECK (sample_pool > 0),
  sample_pool_digest TEXT NULL CHECK (sample_pool_digest ~ '^[0-9a-f]{64}$'),
  origin             TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  assigned_to        UUID NULL,
  assigned_by        UUID NULL,                 -- NULL with a time: Report.Farm staff
  assigned_at        TIMESTAMPTZ NULL,
  acknowledged_by    UUID NULL,
  acknowledged_at    TIMESTAMPTZ NULL,
  visited_by         UUID NULL,
  visited_at         TIMESTAMPTZ NULL,
  finding            TEXT NULL CHECK (finding IN ('verified', 'normal', 'unknown')),
  finding_note       TEXT NULL CHECK (length(finding_note) BETWEEN 1 AND 1000),
  finding_by         UUID NULL,
  finding_at         TIMESTAMPTZ NULL,
  action_text        TEXT NULL CHECK (length(action_text) BETWEEN 1 AND 500),
  action_by          UUID NULL,
  action_at          TIMESTAMPTZ NULL,
  recheck_due        DATE NULL,
  recheck_by         UUID NULL,
  recheck_at         TIMESTAMPTZ NULL,
  reviewed_by        UUID NULL,
  reviewed_at        TIMESTAMPTZ NULL,
  version            INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by         UUID NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT field_visit_sample_recorded CHECK (
    (kind = 'sample') = (sample_seed IS NOT NULL AND sample_pool IS NOT NULL AND sample_pool_digest IS NOT NULL)),
  CONSTRAINT field_visit_finding_whole CHECK ((finding IS NULL) = (finding_at IS NULL)),
  CONSTRAINT field_visit_client_once UNIQUE (tenant_id, client_id)
);
CREATE INDEX IF NOT EXISTS field_visit_farm_idx ON farm.field_visit (tenant_id, farm_id, created_at DESC);
CREATE INDEX IF NOT EXISTS field_visit_zone_open_idx ON farm.field_visit (tenant_id, zone_id) WHERE finding IS NULL;

ALTER TABLE farm.field_visit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.field_visit;
CREATE POLICY tenant_iso ON farm.field_visit
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
