// The US National Weather Service forecast (api.weather.gov). Free for any use; the
// United States only. We must identify ourselves, honour their cache times, and not
// suggest they endorse us. Another source for other countries is another file like this.
//
//   locate(lat, lon)  → { supported: false } or { supported: true, grid, tz }
//   forecast(grid)    → { issued_at, expires_at, hours: [...] }   see rules.mjs for an hour
import { localDay } from './rules.mjs';

export const SOURCE = 'National Weather Service';
const base = () => (process.env.NWS_BASE_URL ?? 'https://api.weather.gov').replace(/\/+$/, '');
// They ask for a way to reach us. Set NWS_CONTACT before launch.
const agent = () => `ReportFarm${process.env.NWS_CONTACT ? ` (${process.env.NWS_CONTACT})` : ''}`;
const H = 3_600_000;

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': agent(), accept: 'application/geo+json' }, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return { status: 404 };
  if (!r.ok) throw new Error(`weather service answered ${r.status}`);
  return { status: r.status, expires: r.headers.get('expires'), body: await r.json() };
}

export async function locate(lat, lon) {
  // Two decimals is about a kilometre: finer than their grid, and no closer to the farm than needed.
  const r = await get(`${base()}/points/${lat.toFixed(2)},${lon.toFixed(2)}`);
  const p = r.body?.properties;
  if (r.status === 404 || !p?.forecastGridData) return { supported: false };
  if (!p.forecastGridData.startsWith(`${base()}/`)) throw new Error('unexpected forecast address');
  localDay(p.timeZone);   // throws on a time zone we cannot use
  return { supported: true, grid: p.forecastGridData, tz: p.timeZone };
}

// "2026-12-17T12:00:00+00:00/PT4H" → start and number of hours
export function interval(text) {
  const [start, dur] = text.split('/');
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?$/.exec(dur ?? '');
  const t = Date.parse(start); const hours = m ? Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0) : 0;
  if (!Number.isFinite(t) || !hours) throw new Error(`bad interval ${text}`);
  return { t, hours };
}

const FIELDS = [
  ['temperature', 'temp_c', 'wmoUnit:degC'], ['relativeHumidity', 'rh', 'wmoUnit:percent'], ['windSpeed', 'wind_kmh', 'wmoUnit:km_h-1'],
  ['windGust', 'gust_kmh', 'wmoUnit:km_h-1'], ['probabilityOfPrecipitation', 'pop', 'wmoUnit:percent'],
  ['quantitativePrecipitation', 'rain_mm', 'wmoUnit:mm'],
];

export function toHours(p) {
  const at = new Map();
  for (const [theirs, ours, unit] of FIELDS) {
    const f = p[theirs];
    if (!f?.values?.length) continue;
    // A silent change of units would turn 30 °F into 30 °C.
    if (f.uom !== unit) throw new Error(`${theirs} is in ${f.uom}, expected ${unit}`);
    for (const { validTime, value } of f.values) {
      if (value == null) continue;
      const { t, hours } = interval(validTime);
      for (let i = 0; i < hours && i < 400; i++) {
        const k = t + i * H;
        if (!at.has(k)) at.set(k, { t: new Date(k).toISOString(), temp_c: null, rh: null, wind_kmh: null, gust_kmh: null, pop: null, rain_mm: null });
        at.get(k)[ours] = ours === 'rain_mm' ? value / hours : value;   // rain is a total for the whole stretch
      }
    }
  }
  return [...at.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

// Neighbouring farms share a grid square; ask once.
const cache = new Map();
export async function forecast(grid) {
  const hit = cache.get(grid);
  if (hit && Date.parse(hit.expires_at) > Date.now()) return hit;
  const r = await get(grid);
  const p = r.body?.properties;
  if (!p?.updateTime) throw new Error('weather service sent no forecast');
  const hours = toHours(p);
  if (hours.filter((h) => h.temp_c != null && Date.parse(h.t) > Date.now()).length < 48) throw new Error('forecast is too short to use');
  const theirs = Date.parse(r.expires ?? '');
  const out = { issued_at: new Date(p.updateTime).toISOString(), hours,
    expires_at: new Date(Math.min(Math.max(theirs || 0, Date.now() + 30 * 60_000), Date.now() + 2 * H)).toISOString() };
  if (cache.size > 2000) cache.clear();
  cache.set(grid, out);
  return out;
}
export const forgetCached = () => cache.clear();
