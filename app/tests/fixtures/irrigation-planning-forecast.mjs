// A made-up hourly forecast in the shape the weather module stores, for the
// irrigation-planning tests. Nothing here uses the network.
const H = 3_600_000;

// The forecast starts at the hour of `from` and runs for `count` hours. Without a shape
// every day is dry and runs from 12 °C before dawn (09:00 UTC) to 28 °C in the afternoon
// (21:00 UTC), so each whole day in a US time zone has the same low and high.
// shape(i, t) → values to put in place for hour i; a null means "the forecast does not say".
export function hourly(from, count = 200, shape = () => ({})) {
  const t0 = Math.floor(from / H) * H;
  return Array.from({ length: count }, (_, i) => {
    const t = t0 + i * H;
    return { t: new Date(t).toISOString(), temp_c: 20 + 8 * Math.cos(2 * Math.PI * (new Date(t).getUTCHours() - 21) / 24),
      rh: 55, wind_kmh: 11, gust_kmh: 16, pop: 0, rain_mm: 0, ...shape(i, t) };
  });
}

// Puts a forecast where the weather module keeps it. `age` is how long ago it was
// fetched, as a Postgres interval.
export const storeForecast = (db, { tenantId, farmId, hours, lat = 42.03, lon = -93.63, tz = 'America/Chicago', age = '5 minutes' }) => db.query(
  `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, supported, lat, lon, tz, issued_at, fetched_at, hours, next_try_at)
   VALUES ($1, $2, 'test', true, $3, $4, $5, now() - $6::interval, now() - $6::interval, $7::jsonb, now() + interval '1 day')
   ON CONFLICT (farm_id) DO UPDATE SET lat = EXCLUDED.lat, lon = EXCLUDED.lon, tz = EXCLUDED.tz, issued_at = EXCLUDED.issued_at,
     fetched_at = EXCLUDED.fetched_at, hours = EXCLUDED.hours, supported = true, next_try_at = EXCLUDED.next_try_at`,
  [farmId, tenantId, lat, lon, tz, age, JSON.stringify(hours)]);
