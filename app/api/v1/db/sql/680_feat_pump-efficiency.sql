-- =============================================================================
-- 680_feat_pump-efficiency.sql: pumps, the meters that measure them, their valve
-- settings and the electricity tariff the customer entered (RF2 combination 6).
-- -----------------------------------------------------------------------------
--   farm.pump              one pump on one farm, and the label of its electricity meter
--   farm.pump_water_meter  the water meter(s) that measure what the pump delivers
--   farm.pump_setting      a valve setting (and head, if known) from a time onwards
--   farm.pump_tariff       the price per kWh from a day onwards, with optional
--                          time-of-use bands, exactly as the customer entered it
-- Meters are linked by their label (farm.instrument.label, unique per farm), so a file
-- taken out and brought in again keeps its pump. The readings stay in farm-instruments'
-- tables (657, energy kind 680_feat_farm-instruments__energy-meters.sql).
-- Using the readings needs the farm's agreement (farm.farm_consent).
-- Only adds. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.pump (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  energy_meter  TEXT NOT NULL CHECK (char_length(energy_meter) BETWEEN 1 AND 64),   -- farm.instrument.label, kind energy_kwh
  created_by    UUID NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pump_name_uq ON farm.pump (tenant_id, farm_id, lower(name));
-- One electricity meter measures one pump.
CREATE UNIQUE INDEX IF NOT EXISTS pump_energy_meter_uq ON farm.pump (tenant_id, farm_id, energy_meter);

CREATE TABLE IF NOT EXISTS farm.pump_water_meter (
  pump_id    UUID NOT NULL REFERENCES farm.pump(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  meter      TEXT NOT NULL CHECK (char_length(meter) BETWEEN 1 AND 64),          -- farm.instrument.label, kind meter_litres
  PRIMARY KEY (pump_id, meter)
);
-- A water meter counts towards one pump only, so no water is counted twice.
CREATE UNIQUE INDEX IF NOT EXISTS pump_water_meter_uq ON farm.pump_water_meter (tenant_id, farm_id, meter);

CREATE TABLE IF NOT EXISTS farm.pump_setting (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  pump_id     UUID NOT NULL REFERENCES farm.pump(id) ON DELETE CASCADE,
  from_at     TIMESTAMPTZ NOT NULL,                                 -- in force from here to the next one
  valve       TEXT NOT NULL CHECK (char_length(valve) BETWEEN 1 AND 60),   -- in the person's words
  head_m      DOUBLE PRECISION NULL CHECK (head_m > 0 AND head_m <= 2000), -- NULL: not recorded
  created_by  UUID NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pump_setting_uq ON farm.pump_setting (pump_id, from_at);
CREATE INDEX IF NOT EXISTS pump_setting_farm_idx ON farm.pump_setting (tenant_id, farm_id);

CREATE TABLE IF NOT EXISTS farm.pump_tariff (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id         UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  pump_id         UUID NOT NULL REFERENCES farm.pump(id) ON DELETE CASCADE,
  effective_from  DATE NOT NULL,                                    -- a farm-local day
  -- As entered: a NUMERIC with no fixed scale keeps the digits the person typed (0.1420 stays 0.1420).
  price_per_kwh   NUMERIC NOT NULL CHECK (price_per_kwh > 0 AND price_per_kwh <= 10 AND scale(price_per_kwh) <= 6),
  -- [{name, days: every_day|weekdays|weekends, from: 'HH:MM', to: 'HH:MM', price_per_kwh}], checked in code
  bands           JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(bands) = 'array'),
  currency        TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  source          TEXT NOT NULL CHECK (char_length(source) BETWEEN 3 AND 200),   -- where the person took it from
  entered_by      UUID NULL,
  entered_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pump_tariff_uq ON farm.pump_tariff (pump_id, effective_from);
CREATE INDEX IF NOT EXISTS pump_tariff_farm_idx ON farm.pump_tariff (tenant_id, farm_id);

ALTER TABLE farm.pump ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pump;
CREATE POLICY tenant_iso ON farm.pump
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.pump_water_meter ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pump_water_meter;
CREATE POLICY tenant_iso ON farm.pump_water_meter
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.pump_setting ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pump_setting;
CREATE POLICY tenant_iso ON farm.pump_setting
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.pump_tariff ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.pump_tariff;
CREATE POLICY tenant_iso ON farm.pump_tariff
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'For each pump: the electricity it used per acre-foot of water its meters recorded, what that electricity cost at the tariff you entered, and a note when it starts using more for the same water.',
  limits_text = 'Needs the farm''s data agreement, an electricity meter and water meter records brought in with Farm instruments, read at the same times. Costs are energy charges only, from the tariff as you entered it: fixed, demand and other charges and taxes are left out, and holidays are priced like other days. A gap, a reset or a rollover in either meter leaves totals unknown, never zero. A rise is compared only at similar flow and the same valve setting, against the pump''s own earlier weeks, with provisional settings. It does not say why the pump uses more, and it never changes a pump or valve.'
 WHERE id = 'pump-efficiency' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('pump-efficiency', 'tests', 'Pump efficiency unit and integration tests, 2026-12-29.') ON CONFLICT DO NOTHING;
