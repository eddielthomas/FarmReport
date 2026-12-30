-- =============================================================================
-- 680_feat_farm-instruments__energy-meters.sql: electricity meters in a farm's own records.
-- -----------------------------------------------------------------------------
-- Adds the reading kind 'energy_kwh' (an electricity meter, in kWh) beside 'meter_litres',
-- 'probe_theta' and 'rain_mm' (657). Like a water meter, an electricity meter is either a
-- register (a running total) or reports what it used in the interval ending at the reading,
-- so it has a meter_mode too. Pump efficiency (680_feat_pump-efficiency.sql) reads these.
--
-- Named under farm-instruments because its CSV importer accepts the new kind
-- (energy_total, energy_interval): a farm-instruments test database gets it too.
--
-- The three CHECKs of 657 that list the kinds are widened, never narrowed: every row
-- 657 allows is still allowed. They had no names of their own, so they are found by what
-- they say. Safe to re-run: the widened ones are found, dropped and added again the same.
-- =============================================================================

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT t.relname AS tbl, c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'farm' AND t.relname IN ('instrument', 'instrument_reading')
       AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%meter_litres%'
  LOOP
    EXECUTE format('ALTER TABLE farm.%I DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

ALTER TABLE farm.instrument ADD CONSTRAINT instrument_kind_check
  CHECK (kind IN ('meter_litres', 'probe_theta', 'rain_mm', 'energy_kwh'));
-- Water and electricity meters have a mode (total or interval); probes and rain gauges do not.
ALTER TABLE farm.instrument ADD CONSTRAINT instrument_meter_mode_kind_check
  CHECK ((kind IN ('meter_litres', 'energy_kwh')) = (meter_mode IS NOT NULL));
ALTER TABLE farm.instrument_reading ADD CONSTRAINT instrument_reading_kind_check
  CHECK (kind IN ('meter_litres', 'probe_theta', 'rain_mm', 'energy_kwh'));
