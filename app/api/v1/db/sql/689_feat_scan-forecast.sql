-- =============================================================================
-- 689_feat_scan-forecast.sql: forecasts from the AlphaGeo gateway, and the yield report.
-- -----------------------------------------------------------------------------
-- farm.crop_forecast   one forecast for one field, one variable (greenness, harvest
--                      window, yield), one issue of one model. Kept as the gateway's
--                      document gave it, after features/scan-forecast/contract.mjs checked
--                      it: a range (p10, p50, p90) or an abstention, never a single number.
--                      What may be shown is decided when it is read (contract.present()):
--                      tier, the gateway's own label, history, origin.
--
-- The forecast document is a DRAFT, to be confirmed with the gateway owner
-- (docs/features/scan-forecast.md). Nothing is switched on: scan.forecast and report.yield
-- are marked built and stay 'planned' until the gateway serves forecasts and the owner
-- decides. Additive and safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.crop_forecast (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id          UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id          UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  variable         TEXT NOT NULL CHECK (variable IN ('greenness', 'harvest_window', 'yield')),
  issued_at        TIMESTAMPTZ NOT NULL,
  model_name       TEXT NOT NULL CHECK (length(model_name) BETWEEN 1 AND 80),
  model_version    TEXT NOT NULL CHECK (length(model_version) BETWEEN 1 AND 80),
  contract_version TEXT NOT NULL CHECK (contract_version ~ '^0\.1\.[0-9]{1,3}$'),
  tier             TEXT NOT NULL CHECK (length(tier) BETWEEN 1 AND 40),       -- as the gateway stated it
  tier_label       TEXT NULL CHECK (tier_label IS NULL OR tier_label = 'not_yet_qualified'),
  origin           TEXT NOT NULL CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  history_seasons  INTEGER NULL CHECK (history_seasons IS NULL OR history_seasons BETWEEN 0 AND 100),
  abstain          TEXT NULL CHECK (abstain IS NULL OR abstain IN ('too_little_history', 'no_crop', 'no_coverage', 'not_applicable')),
  crop             TEXT NULL CHECK (crop IS NULL OR length(crop) BETWEEN 1 AND 60),
  unit             TEXT NULL CHECK (unit IS NULL OR unit IN ('bu/ac', 'ton/ac', 'cwt/ac', 't/ha', 'index', 'date')),
  season           INTEGER NULL CHECK (season IS NULL OR season BETWEEN 2000 AND 2100),
  -- greenness: { horizon: {from,to}, steps: [{date,p10,p50,p90}] }; harvest_window and yield:
  -- { p10, p50, p90 } (dates for the harvest window). NULL exactly when it abstains.
  ranges           JSONB NULL,
  basis            JSONB NOT NULL DEFAULT '{}'::jsonb,                         -- { inputs: [...], method }
  received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((abstain IS NULL) = (ranges IS NOT NULL)),
  UNIQUE (tenant_id, zone_id, variable, issued_at, model_version)
);
CREATE INDEX IF NOT EXISTS crop_forecast_farm_idx ON farm.crop_forecast (tenant_id, farm_id, variable, issued_at DESC);

ALTER TABLE farm.crop_forecast ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.crop_forecast;
CREATE POLICY tenant_iso ON farm.crop_forecast
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
-- People limited to one supplier: farm.apply_supplier_scope() covers this table by farm_id.

UPDATE platform.capability SET built = true,
  summary = 'Where each field''s greenness, harvest timing and yield are likely heading, as a range, from the AlphaGeo forecast service.',
  limits_text = 'Waiting for the AlphaGeo gateway: it does not serve forecasts yet, and the shape of a forecast is a draft still to be agreed with it. Every forecast is a likely range, never a single number. Fields with fewer than 3 past seasons get no forecast. Forecasts the service has not qualified are shown only with a "not yet qualified" label. A forecast, not a measurement.'
 WHERE id = 'scan.forecast' AND NOT built;
-- Its code calls the AlphaGeo gateway (625_card_gate.sql): a trial needs a checked card.
UPDATE platform.capability SET calls_outside = true WHERE id IN ('scan.forecast') AND NOT calls_outside;

UPDATE platform.capability SET built = true,
  summary = 'A likely range for each field''s harvest, with when the forecast was made and what it rests on.',
  limits_text = 'Waiting for the AlphaGeo gateway forecasts (scan.forecast). Ranges only, never a single number. A field without a range is listed as missing, never counted as zero, and the farm then gets no total. Not an appraisal and not measured at harvest.'
 WHERE id = 'report.yield' AND NOT built;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.forecast', 'tests', 'Forecast contract, honesty rules and gateway adapter tests with a stand-in, 2026-12-29. Not run against the gateway: it has no forecast endpoint yet.'),
('report.yield', 'tests', 'Yield report tests on stand-in forecasts, 2026-12-29.')
ON CONFLICT DO NOTHING;
