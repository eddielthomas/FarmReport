-- =============================================================================
-- 690_feat_scan-forecast__contracts.sql: contracted volumes, and the contract-risk report.
-- -----------------------------------------------------------------------------
-- farm.supply_contract   what a buyer has contracted from one of its suppliers: one crop,
--                        one season, an amount in bushels, tons or hundredweight. Typed in
--                        by the buyer's owners and managers. One row per supplier, crop and
--                        season.
--
-- These are the buyer's commercial terms. A person limited to one supplier's farms sees no
-- row (the policy below, and the routes refuse them too): not even their own supplier's,
-- because a supplier's people are not the buyer. report.contract is marked built and stays
-- 'planned'. Additive and safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.supply_contract (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  crop        TEXT NOT NULL CHECK (crop ~ '^[a-z][a-z .''-]{0,59}$'),
  season      INTEGER NOT NULL CHECK (season BETWEEN 2000 AND 2100),
  volume      NUMERIC NOT NULL CHECK (volume > 0 AND volume <= 1e10),
  unit        TEXT NOT NULL CHECK (unit IN ('bu', 'ton', 'cwt')),
  updated_by  UUID NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The supplier must be this account's (supplier_tenant_id_uq, 380).
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES farm.supplier (tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, supplier_id, crop, season)
);
CREATE INDEX IF NOT EXISTS supply_contract_season_idx ON farm.supply_contract (tenant_id, season);

ALTER TABLE farm.supply_contract ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.supply_contract;
CREATE POLICY tenant_iso ON farm.supply_contract
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
-- Restrictive, like 380's: someone limited to a supplier sees and writes nothing here.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'farm.supply_contract'::regclass AND polname = 'supplier_scope') THEN
    CREATE POLICY supplier_scope ON farm.supply_contract AS RESTRICTIVE
      USING ((SELECT farm.scope_supplier()) IS NULL) WITH CHECK ((SELECT farm.scope_supplier()) IS NULL);
  END IF;
END $$;

UPDATE platform.capability SET built = true,
  summary = 'For each supplier, the volume you contracted against the forecast range for its farms: likely to deliver, at risk, or not enough data.',
  limits_text = 'Waiting for the AlphaGeo gateway forecasts (scan.forecast, report.yield). You type in the contracted volumes. "Likely" means even the cautious low end of the forecast reaches the volume; otherwise it is at risk. A supplier with any field missing a forecast range gets "not enough data", never a guess. Bushels and tons are not converted into each other. Not for people limited to one supplier.'
 WHERE id = 'report.contract' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('report.contract', 'tests', 'Contract-risk rules and report tests on stand-in forecasts, supplier and account isolation, 2026-12-29.')
ON CONFLICT DO NOTHING;
