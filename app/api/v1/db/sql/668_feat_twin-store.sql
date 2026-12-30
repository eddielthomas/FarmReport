-- =============================================================================
-- 668_feat_twin-store.sql: the Twin Studio's twins and satellite builds, on the server.
-- -----------------------------------------------------------------------------
-- farm.twin           one twin (a building, machine, crop bed, field, herd, water or
--                     access asset drawn on the farm map), shared by the account.
-- farm.twin_scan_job  one satellite build a person started from the studio; theirs only.
-- Before this, both lived only in the browser (docs/core/studio.md). Both tables have
-- farm_id, so the supplier rule (380_supplier_scope.sql, applied again after every
-- migration run) covers them: a person limited to one supplier sees only rows on its farms.
-- Code: api/v1/farm/features/twin-store/. Notes: docs/features/twin-store.md
-- Additive and safe to re-run. Never sets state.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.twin (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  id          TEXT NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  farm_id     UUID NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,   -- NULL: placed on no farm
  kind        TEXT NOT NULL CHECK (kind ~ '^[a-z0-9_-]{1,40}$'),              -- the studio's object kind (barn, pivot, field…)
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  geometry    JSONB NOT NULL CHECK (jsonb_typeof(geometry) = 'object'),        -- point | rect | circle | polyline | polygon
  data        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 400000),
  created_by  UUID NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  UUID NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS twin_farm_idx ON farm.twin (tenant_id, farm_id);

ALTER TABLE farm.twin ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.twin;
CREATE POLICY tenant_iso ON farm.twin
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

CREATE TABLE IF NOT EXISTS farm.twin_scan_job (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL,                                                  -- the person who started it
  id          TEXT NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  farm_id     UUID NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 200000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, id)
);

ALTER TABLE farm.twin_scan_job ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.twin_scan_job;
CREATE POLICY tenant_iso ON farm.twin_scan_job
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- The catalogue row was built already (341). Its limits said "Saved only in this browser
-- for now.", which is no longer true: changed only while it still says that.
UPDATE platform.capability SET built = true,
  limits_text = 'Saved for your whole account: everyone in it sees the twins, and owners and managers change them. Readings, logs and dates are what people typed or what a satellite build copied in; nothing is connected to a device. When two people change the same twin at once, the last change saved is kept.'
 WHERE id = 'twin-objects' AND (NOT built OR limits_text = 'Saved only in this browser for now.');
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('twin-objects', 'tests', 'Twin store tests (tests/unit/twin-store.test.mjs, tests/integration/twin-store.test.mjs), 2026-12-24.')
ON CONFLICT DO NOTHING;
