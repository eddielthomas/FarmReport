-- =============================================================================
-- 435_feat_season-weather.sql: "Season so far", the weather that already happened.
-- -----------------------------------------------------------------------------
-- Part of the weather-alerts capability, which is already in the catalogue: nothing
-- there is changed here, and nothing is switched on. Safe to re-run.
-- =============================================================================

-- The daily series for each farm's area, as the source gave it. A failed refresh keeps
-- the last good days and says when they were fetched.
CREATE TABLE IF NOT EXISTS farm.season_weather (
  farm_id     UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  source      TEXT NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,         -- rounded to 0.01 degree before it leaves us
  lon         DOUBLE PRECISION NOT NULL,
  days        JSONB NULL,                        -- { from, tmax_c: [], tmin_c: [], rain_mm: [] }, one entry a day
  fetched_at  TIMESTAMPTZ NULL,                  -- when the source last answered
  next_try_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error       TEXT NULL
);

-- No row means the defaults in features/season-weather/rules.mjs.
CREATE TABLE IF NOT EXISTS farm.season_weather_setting (
  farm_id      UUID PRIMARY KEY REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  tenant_id    UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  season_start TEXT NOT NULL CHECK (season_start ~ '^\d\d-\d\d$'),
  crop         TEXT NOT NULL CHECK (length(crop) BETWEEN 1 AND 40),
  updated_by   UUID NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE farm.season_weather ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.season_weather;
CREATE POLICY tenant_iso ON farm.season_weather
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

ALTER TABLE farm.season_weather_setting ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.season_weather_setting;
CREATE POLICY tenant_iso ON farm.season_weather_setting
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
