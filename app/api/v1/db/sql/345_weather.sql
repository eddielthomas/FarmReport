-- =============================================================================
-- 345_weather.sql: the forecast for each farm, and warnings from it.
-- -----------------------------------------------------------------------------
-- Built, not switched on: that is done from the control page. Safe to re-run.
-- =============================================================================

-- The latest forecast only. A failed refresh keeps the old one and says when it was.
CREATE TABLE IF NOT EXISTS farm.weather_forecast (
  farm_id     UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,
  supported   BOOLEAN NOT NULL DEFAULT true,     -- false: the source does not cover this place
  lat         DOUBLE PRECISION NOT NULL,         -- rounded to 0.01 degree before it leaves us
  lon         DOUBLE PRECISION NOT NULL,
  grid        TEXT NULL,
  tz          TEXT NULL,
  located_at  TIMESTAMPTZ NULL,
  issued_at   TIMESTAMPTZ NULL,
  fetched_at  TIMESTAMPTZ NULL,
  hours       JSONB NOT NULL DEFAULT '[]'::jsonb,
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error       TEXT NULL
);
CREATE INDEX IF NOT EXISTS weather_forecast_due_idx ON farm.weather_forecast (next_try_at);

-- No row means the defaults in farm/weather/rules.mjs. NULL in a row means "do not warn".
CREATE TABLE IF NOT EXISTS farm.weather_rule (
  farm_id    UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  frost_f    NUMERIC NULL CHECK (frost_f BETWEEN 10 AND 45),
  frost_from TEXT NOT NULL CHECK (frost_from ~ '^\d\d-\d\d$'),
  frost_to   TEXT NOT NULL CHECK (frost_to ~ '^\d\d-\d\d$'),
  heat_f     NUMERIC NULL CHECK (heat_f BETWEEN 70 AND 120),
  gust_mph   NUMERIC NULL CHECK (gust_mph BETWEEN 15 AND 100),
  rain_in    NUMERIC NULL CHECK (rain_in BETWEEN 0.25 AND 10),
  updated_by UUID NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['weather_forecast', 'weather_rule'] LOOP
    EXECUTE format('ALTER TABLE farm.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_iso ON farm.%I', t);
    EXECUTE format('CREATE POLICY tenant_iso ON farm.%I USING (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS farm_alert_one_live_weather
  ON farm.alert (farm_id, category) WHERE status IN ('open', 'ack') AND category IN ('frost', 'heat', 'wind', 'rain');

UPDATE platform.capability SET built = true,
  summary = 'The hourly forecast for each farm, seven days ahead.',
  limits_text = 'Farms in the United States only. One forecast for the whole farm, from the National Weather Service.'
 WHERE id = 'scan.weather' AND NOT built;
UPDATE platform.capability SET built = true,
  limits_text = 'A forecast, not a measurement: it can be wrong, and low spots get colder. Warnings look three days ahead. Spray hours are a guide only: the product label and your state''s rules decide. Not a replacement for official warnings. United States only.'
 WHERE id = 'weather-alerts' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.weather','tests','Forecast reading and refresh tests, 2026-12-17.'),
('weather-alerts','tests','Weather rule and alert tests, 2026-12-17.')
ON CONFLICT DO NOTHING;
